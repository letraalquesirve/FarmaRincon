// src/services/SyncService.js
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  importDatabaseFromFile,
  checkTablesStatus,
  getDb,
  obtenerDeviceId,
  abrirCopiaParaMerge,
  cerrarCopiaParaMerge,
  crearCopiaParaSubir,
  marcarLocalSincronizado,
  contarCambiosPendientes,
} from './SQLiteService';
import { planificarMerge, aplicarMerge } from './MergeService';

// Configuración
const VPS_BASE_URL = 'https://gp.letraalquesirve.org';
const BASE_FILENAME = 'BDSQLite';

// ─────────────────────────────────────────────────────────────
// SINCRONIZACIÓN CON MERGE (sin bloqueo)
//
// Antes: se bajaba la BD, se bloqueaba (LOCK), se editaba y se subía; nadie
// más podía subir mientras tanto. Ahora no hay bloqueo: cada celular baja
// cuando quiere y, al subir, primero UNE (merge) su BD con la última copia
// del servidor, registro por registro (ver MergeService.js). Si el mismo
// registro cambió en los dos lados, el usuario elige cuál dejar (con el más
// reciente ya marcado). Luego sube el resultado como una copia nueva.
//
// El servidor no cambia: se sigue usando la colección 'backups' de
// PocketBase, con estado 'UNLOCK' (ya nunca se pone 'LOCK').
// ─────────────────────────────────────────────────────────────

// Nombre de archivo: SYNC-BDSQLite-YYYY-MM-DD-HH-MM-USUARIO.sql
const generarNombreArchivo = (usuario) => {
  const ahora = new Date();
  const año = ahora.getFullYear();
  const mes = String(ahora.getMonth() + 1).padStart(2, '0');
  const dia = String(ahora.getDate()).padStart(2, '0');
  const hora = String(ahora.getHours()).padStart(2, '0');
  const minuto = String(ahora.getMinutes()).padStart(2, '0');
  const limpio = String(usuario || 'usuario').replace(/[^A-Za-z0-9_]/g, '_');
  return `SYNC-${BASE_FILENAME}-${año}-${mes}-${dia}-${hora}-${minuto}-${limpio}.sql`;
};

// Parsear nombre de archivo para extraer información
export const parseNombreArchivo = (filename) => {
  const parts = filename.split('-');
  if (parts.length < 7) return null;

  return {
    estado: parts[0],
    fecha: `${parts[2]}-${parts[3]}-${parts[4]}-${parts[5]}-${parts[6]}`.replace('.sql', ''),
    usuario: parts[7]?.replace('.sql', '') || 'unknown',
    nombreCompleto: filename,
  };
};

// ─────────────────────────────────────────────────────────────
// OPERACIONES CON EL VPS
// ─────────────────────────────────────────────────────────────

// Lista de copias en el VPS, la más nueva primero
const listRemoteBackups = async () => {
  try {
    const response = await fetch(
      `${VPS_BASE_URL}/api/collections/backups/records?sort=-created&perPage=20`
    );
    if (!response.ok) return [];
    const data = await response.json();
    return data.items || [];
  } catch (error) {
    console.error('Error listando backups remotos:', error);
    return [];
  }
};

// Subir archivo al VPS (como una copia nueva, nunca bloqueada)
export const uploadToVPS = async (localUri, usuario) => {
  const nombreArchivo = generarNombreArchivo(usuario);

  let tamanoBytes = 0;
  try {
    const info = await FileSystem.getInfoAsync(localUri);
    tamanoBytes = info.size || 0;
  } catch (e) {
    console.warn('No se pudo calcular el tamaño del archivo:', e);
  }

  const formData = new FormData();
  formData.append('file', {
    uri: localUri,
    name: nombreArchivo,
    type: 'application/sql',
  });
  // Campos reales de la colección 'backups' en PocketBase
  formData.append('estado', 'UNLOCK');
  formData.append('tamano_bytes', String(tamanoBytes));
  formData.append('notas', `Sincronizado por ${usuario} el ${new Date().toISOString()}`);
  formData.append('usuario', usuario);
  formData.append('filename', nombreArchivo);

  const response = await fetch(`${VPS_BASE_URL}/api/collections/backups/records`, {
    method: 'POST',
    body: formData,
    headers: {
      'Content-Type': 'multipart/form-data',
    },
  });

  if (!response.ok) {
    let detalle = '';
    try {
      detalle = await response.text();
    } catch (e) {
      // sin cuerpo legible
    }
    throw new Error(`HTTP ${response.status}: ${detalle}`);
  }
  return await response.json();
};

// Descargar archivo del VPS
export const downloadFromVPS = async (fileUrl) => {
  try {
    const localPath = `${FileSystem.documentDirectory}downloaded_backup.sql`;
    await FileSystem.deleteAsync(localPath, { idempotent: true });
    const downloadResult = await FileSystem.downloadAsync(fileUrl, localPath);

    if (downloadResult.status === 200) {
      console.log('✅ Backup descargado del VPS:', localPath);
      return localPath;
    }
    throw new Error(`HTTP ${downloadResult.status}`);
  } catch (error) {
    console.error('❌ Error descargando backup del VPS:', error);
    return null;
  }
};

// La copia más reciente del VPS (las CLOSED ya fueron superadas)
export const getLatestBackup = async () => {
  const backups = await listRemoteBackups();
  const disponibles = backups.filter(
    (b) => b.file && (b.estado === 'UNLOCK' || b.estado === 'LOCK')
  );
  if (disponibles.length === 0) return null;

  disponibles.sort((a, b) => new Date(b.created) - new Date(a.created));
  return disponibles[0];
};

const urlDeBackup = (backup) => `${VPS_BASE_URL}/api/files/backups/${backup.id}/${backup.file}`;

const guardarInfoSync = async (info) => {
  try {
    await AsyncStorage.setItem(
      'ultimoBackupInfo',
      JSON.stringify({ ...info, fechaCargadoLocal: new Date().toISOString() })
    );
    // Del modelo viejo con bloqueo: ya no se usa
    await AsyncStorage.removeItem('miLockActual');
  } catch (e) {
    console.warn('No se pudo guardar la info de la sincronización:', e);
  }
};

// ─────────────────────────────────────────────────────────────
// Sincronizar
// ─────────────────────────────────────────────────────────────

// Baja la última copia del servidor y la une con la BD de este celular.
// Si subir = true, después sube el resultado (solo si hay algo nuevo que
// el servidor no tenga).
//
// resolverConflictos(conflictos) debe devolver una promesa con
// { [conflicto.id]: 'local' | 'remoto' }, o null si el usuario cancela
// (en ese caso no se cambia nada).
//
// Devuelve { ok, cancelado, recibidos, conflictos, subido, mensaje }.
export const sincronizarConServidor = async ({
  usuario,
  subir = true,
  onProgress,
  resolverConflictos,
}) => {
  const resultado = {
    ok: false,
    cancelado: false,
    recibidos: 0,
    conflictos: 0,
    subido: false,
    catalogo: false,
    mensaje: '',
  };

  try {
    const local = await getDb();
    const deviceId = await obtenerDeviceId();

    // Hasta 3 vueltas: si otro celular sube justo mientras unimos, se
    // vuelve a unir con su copia antes de subir (nadie pisa a nadie).
    for (let intento = 0; intento < 3; intento++) {
      onProgress?.('🔍 Buscando la última copia en el servidor...');
      const ultima = await getLatestBackup();
      let plan = null;

      if (ultima) {
        onProgress?.('📥 Descargando la copia del servidor...');
        const ruta = await downloadFromVPS(urlDeBackup(ultima));
        if (!ruta) {
          resultado.mensaje = 'No se pudo descargar la copia del servidor. Revisa la conexión.';
          return resultado;
        }

        onProgress?.('🔀 Comparando con tus datos...');
        const remoto = await abrirCopiaParaMerge(ruta);
        try {
          plan = await planificarMerge(local, remoto);

          let decisiones = {};
          if (plan.conflictos.length > 0) {
            onProgress?.(`⚠️ ${plan.conflictos.length} registro(s) cambiaron en los dos lados`);
            decisiones = resolverConflictos
              ? await resolverConflictos(plan.conflictos)
              : Object.fromEntries(plan.conflictos.map((c) => [c.id, c.sugerido]));
            if (!decisiones) {
              resultado.cancelado = true;
              resultado.mensaje = 'Sincronización cancelada. No se cambió nada.';
              return resultado;
            }
          }

          onProgress?.('💾 Uniendo los cambios...');
          const res = await aplicarMerge(local, remoto, plan, decisiones, deviceId);
          resultado.recibidos += res.recibidos + res.conflictosRemoto;
          resultado.conflictos += plan.conflictos.length;
          resultado.catalogo = resultado.catalogo || res.catalogo;
        } finally {
          await cerrarCopiaParaMerge(remoto);
          await FileSystem.deleteAsync(ruta, { idempotent: true });
        }
      }

      const infoBase = {
        filename: ultima?.file || null,
        subidoPor: ultima?.usuario || null,
        fechaSubida: ultima?.created || null,
        estado: 'SYNC',
      };

      if (!subir) {
        await guardarInfoSync({ ...infoBase, tipo: 'bajada' });
        resultado.ok = true;
        return resultado;
      }

      const pendientes = await contarCambiosPendientes();
      const hayQueSubir = !ultima || !plan || plan.hayQueSubir || pendientes > 0;
      if (!hayQueSubir) {
        await guardarInfoSync({ ...infoBase, tipo: 'sin cambios' });
        resultado.ok = true;
        return resultado;
      }

      // ¿Alguien subió mientras uníamos? Entonces unir otra vez con esa copia
      const ultimaAhora = await getLatestBackup();
      if ((ultimaAhora?.id || null) !== (ultima?.id || null)) {
        onProgress?.('🔁 Otro celular acaba de subir cambios, uniendo también esos...');
        continue;
      }

      onProgress?.('☁️ Subiendo al servidor...');
      const copia = await crearCopiaParaSubir();
      try {
        const subido = await uploadToVPS(copia, usuario);
        await marcarLocalSincronizado();
        resultado.subido = true;
        await guardarInfoSync({
          filename: subido?.file || null,
          subidoPor: usuario,
          fechaSubida: subido?.created || new Date().toISOString(),
          estado: 'SYNC',
          tipo: 'subida',
        });
      } finally {
        await FileSystem.deleteAsync(copia, { idempotent: true });
      }
      resultado.ok = true;
      return resultado;
    }

    resultado.mensaje =
      'El servidor recibió varias subidas seguidas mientras sincronizabas. Tus cambios siguen guardados aquí; intenta de nuevo en un momento.';
    return resultado;
  } catch (error) {
    console.error('Error en sincronizarConServidor:', error);
    resultado.mensaje = `Error: ${error.message}`;
    return resultado;
  }
};

// Primera descarga en un celular nuevo (BD vacía): trae la última copia
// del servidor tal cual, REEMPLAZANDO la BD local. Ya no bloquea nada.
export const loadFromVPS = async (usuario, onProgress) => {
  try {
    onProgress?.('🔍 Buscando la última copia en el servidor...');
    const latestBackup = await getLatestBackup();

    if (!latestBackup) {
      onProgress?.('⚠️ No hay copias disponibles en el servidor');
      return false;
    }

    onProgress?.(`📥 Descargando: ${latestBackup.file}...`);
    const localPath = await downloadFromVPS(urlDeBackup(latestBackup));

    if (!localPath) {
      onProgress?.('❌ Error al descargar la copia');
      return false;
    }

    onProgress?.('💾 Importando base de datos...');
    const imported = await importDatabaseFromFile(localPath);

    if (imported) {
      onProgress?.('✅ Base de datos descargada');
      await guardarInfoSync({
        filename: latestBackup.file,
        subidoPor: latestBackup.usuario || 'desconocido',
        fechaSubida: latestBackup.created,
        estado: 'SYNC',
        tipo: 'descarga completa',
      });
      return true;
    }

    onProgress?.('❌ Error al importar la base de datos');
    return false;
  } catch (error) {
    console.error('Error en loadFromVPS:', error);
    onProgress?.(`❌ Error: ${error.message}`);
    return false;
  }
};

// Devuelve la info de la última sincronización de este celular (o null si
// nunca se ha hecho ninguna), para mostrarla en pantalla.
export const getUltimoBackupInfo = async () => {
  try {
    const raw = await AsyncStorage.getItem('ultimoBackupInfo');
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    console.warn('No se pudo leer la info del backup cargado:', e);
    return null;
  }
};

// Verificar si la BD local tiene datos
export const hasLocalData = async () => {
  const status = await checkTablesStatus();
  const totalRecords = Object.values(status).reduce((a, b) => a + b, 0);
  return totalRecords > 0;
};

// ─────────────────────────────────────────────────────────────
// TOKENS DE PUSH: van DIRECTO a PocketBase, sin pasar por el candado
// pesado de la BD completa. Es un dato chiquito y necesita estar
// fresco para que las notificaciones funcionen entre celulares -
// esperar al ciclo lento de Cargar/Salvar BD lo dejaría desactualizado
// la mayoría del tiempo.
//
// IMPORTANTE: requiere que la colección 'usuarios' en PocketBase tenga
// un campo de texto 'pushtoken' TODO EN MINÚSCULAS (agregarlo a mano en
// el admin si no existe todavía - así, sin camelCase, para que coincida
// con el resto de los campos de tu PocketBase, todos en minúsculas -
// si no existe, estas llamadas simplemente no hacen nada, PocketBase
// ignora campos que no reconoce).
// ─────────────────────────────────────────────────────────────

// Publica el token de este celular en PocketBase, buscando el registro
// del usuario por nombre (case-insensitive)
export const publicarPushTokenEnServidor = async (nombreUsuario, pushToken) => {
  try {
    const buscar = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records?filter=${encodeURIComponent(
        `nombre="${nombreUsuario}"`
      )}`
    );
    if (!buscar.ok) return false;
    const data = await buscar.json();
    const registro = (data.items || [])[0];
    if (!registro) return false;

    const actualizar = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records/${registro.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pushtoken: pushToken }),
      }
    );
    return actualizar.ok;
  } catch (error) {
    console.error('Error publicando push token en servidor:', error);
    return false;
  }
};

// Trae, en vivo, los tokens de todos los admins directo de PocketBase
// (no de la copia local, que puede estar desactualizada)
// Trae, en vivo, token de push y email de todos los admins directo de
// PocketBase (no de la copia local, que puede estar desactualizada) -
// una sola consulta para las dos cosas, ya que casi siempre se necesitan
// juntas al mandar un aviso.
export const obtenerDestinatariosAdminsEnVivo = async () => {
  try {
    const response = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records?filter=${encodeURIComponent(
        `tipo="admin"`
      )}&perPage=200`
    );
    if (!response.ok) return null; // null = "no se pudo" (distinto de [] = "sin admins")
    const data = await response.json();
    return (data.items || []).map((u) => ({
      pushToken: u.pushtoken || null,
      email: u.email || null,
    }));
  } catch (error) {
    console.error('Error obteniendo destinatarios de admins en vivo:', error);
    return null;
  }
};

// Publica un usuario (creado o editado en la App) directo en PocketBase,
// sin pasar por el candado pesado de la BD completa - así cualquier
// usuario nuevo (sobre todo admins) puede empezar a recibir push sin
// esperar un ciclo completo de Cargar/Salvar BD. Si ya existe (por
// nombre), lo actualiza; si no, lo crea. Requiere red - si falla, quien
// llama debe avisar que el usuario quedó pendiente de subir.
export const publicarUsuarioEnServidor = async (nombre, tipo, email = '') => {
  try {
    const buscar = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records?filter=${encodeURIComponent(
        `nombre="${nombre}"`
      )}`
    );
    if (!buscar.ok) return false;
    const data = await buscar.json();
    const existente = (data.items || [])[0];

    if (existente) {
      const actualizar = await fetch(
        `${VPS_BASE_URL}/api/collections/usuarios/records/${existente.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tipo, email }),
        }
      );
      return actualizar.ok;
    }

    const crear = await fetch(`${VPS_BASE_URL}/api/collections/usuarios/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nombre, tipo, email }),
    });
    return crear.ok;
  } catch (error) {
    console.error('Error publicando usuario en servidor:', error);
    return false;
  }
};

// Elimina (por nombre) el registro de usuario en PocketBase, para que no
// quede huérfano ahí cuando se borra desde la App
export const eliminarUsuarioEnServidor = async (nombre) => {
  try {
    const buscar = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records?filter=${encodeURIComponent(
        `nombre="${nombre}"`
      )}`
    );
    if (!buscar.ok) return false;
    const data = await buscar.json();
    const existente = (data.items || [])[0];
    if (!existente) return true; // ya no estaba, nada que borrar

    const borrar = await fetch(
      `${VPS_BASE_URL}/api/collections/usuarios/records/${existente.id}`,
      { method: 'DELETE' }
    );
    return borrar.ok;
  } catch (error) {
    console.error('Error eliminando usuario en servidor:', error);
    return false;
  }
};

// ─────────────────────────────────────────────────────────────
// MÓDULOS VISIBLES PARA EL ROL "user" - configuración única y
// compartida (no por usuario individual), directo de PocketBase, sin
// pasar por el candado pesado de la BD completa (para que un cambio de
// permisos se sienta casi inmediato en todos los celulares).
//
// IMPORTANTE: requiere una colección nueva en PocketBase llamada
// 'configuracion', con UN campo de texto 'modulosuser' TODO EN
// MINÚSCULAS (para coincidir con el resto del esquema de PocketBase,
// que es todo en minúsculas puras - igual que 'pushtoken'). Texto
// plano, separado por comas, ej: 'Inventario,Pedidos'. Solo debe
// existir UN registro en esa colección - si no existe ninguno, se crea
// el primero al guardar por primera vez desde la app.
// ─────────────────────────────────────────────────────────────

// Trae, en vivo, la lista de módulos permitidos para el rol "user".
// Devuelve un array de nombres, o null si no se pudo consultar (sin
// red) - null es distinto de [] (que significa "configurado, pero sin
// ningún módulo permitido").
export const obtenerModulosPermitidosUserEnVivo = async () => {
  try {
    const response = await fetch(
      `${VPS_BASE_URL}/api/collections/configuracion/records?perPage=1`
    );
    if (!response.ok) return null;
    const data = await response.json();
    const registro = (data.items || [])[0];
    if (!registro) return null; // nunca se ha configurado nada todavía
    const texto = (registro.modulosuser || '').trim();
    return texto ? texto.split(',').map((m) => m.trim()) : [];
  } catch (error) {
    console.error('Error obteniendo módulos permitidos en vivo:', error);
    return null;
  }
};

// Publica la lista de módulos permitidos para el rol "user" - crea el
// registro único si todavía no existe, o lo actualiza si ya existe.
export const publicarModulosPermitidosUser = async (modulos) => {
  try {
    const texto = (modulos || []).join(',');
    const buscar = await fetch(
      `${VPS_BASE_URL}/api/collections/configuracion/records?perPage=1`
    );
    if (!buscar.ok) return false;
    const data = await buscar.json();
    const existente = (data.items || [])[0];

    if (existente) {
      const actualizar = await fetch(
        `${VPS_BASE_URL}/api/collections/configuracion/records/${existente.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modulosuser: texto }),
        }
      );
      return actualizar.ok;
    }

    const crear = await fetch(`${VPS_BASE_URL}/api/collections/configuracion/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ modulosuser: texto }),
    });
    return crear.ok;
  } catch (error) {
    console.error('Error publicando módulos permitidos:', error);
    return false;
  }
};
