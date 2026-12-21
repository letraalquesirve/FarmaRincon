// src/services/SQLiteService.js
import * as SQLite from 'expo-sqlite';
import * as FileSystem from 'expo-file-system/legacy';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  prepararEsquemaSync,
  setMeta,
  marcarTodoSincronizado,
  contarCambiosLocales,
} from './syncEsquema';

let db = null;

// ─────────────────────────────────────────────────────────────
// INICIALIZAR BASE DE DATOS (CREAR TABLAS SI NO EXISTEN)
// ─────────────────────────────────────────────────────────────
export const initDatabase = async () => {
  if (db) return db;

  db = await SQLite.openDatabaseAsync('farmacia.db');

  await crearTablas(db);

  // Columnas y triggers de la sincronización con merge (id único, versión,
  // fecha de cambio y borrado marcado). Ver syncEsquema.js.
  await prepararEsquemaSync(db, { crearTriggers: true });
  await registrarDeviceId(db);

  console.log('✅ Base de datos SQLite inicializada');
  return db;
};

// Id propio de ESTE celular (se guarda fuera de la BD, así no se pierde ni
// se copia al importar el archivo de otro celular).
const DEVICE_ID_KEY = 'farmarincon_device_id';
export const obtenerDeviceId = async () => {
  let id = await AsyncStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
    await AsyncStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
};

const registrarDeviceId = async (dbInstance) => {
  const id = await obtenerDeviceId();
  await setMeta(dbInstance, 'device_id', id);
};

// Crea las tablas que falten y agrega las columnas nuevas. Se usa en la BD
// del celular y también en la copia descargada del servidor (que puede ser
// de una versión más vieja de la app).
export const crearTablas = async (dbInstance) => {
  // Crear tablas (estructura completa)
  await dbInstance.execAsync(`
    -- Tabla de medicamentos
    CREATE TABLE IF NOT EXISTS medicamentos (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      presentacion TEXT,
      categoria TEXT,
      cantidad INTEGER DEFAULT 0,
      vencimiento TEXT,
      imagen TEXT,
      audio TEXT,
      fechaRegistro TEXT,
      activo INTEGER DEFAULT 1,
      fechaBaja TEXT,
      userName TEXT,
      userId TEXT,
      ubicacion TEXT,
      fechaEdicion TEXT,
      editadoPor TEXT,
      fechaReactivacion TEXT,
      reactivadoPor TEXT,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Tabla de pedidos
    CREATE TABLE IF NOT EXISTS pedidos (
      id TEXT PRIMARY KEY,
      nombreSolicitante TEXT NOT NULL,
      lugarResidencia TEXT,
      telefonoContacto TEXT,
      notas TEXT,
      medicamentosSolicitados TEXT,
      atendido INTEGER DEFAULT 0,
      entregasRealizadas TEXT,
      fechaPedido TEXT,
      fechaAtencion TEXT,
      creadoPor TEXT,
      atendidoPor TEXT,
      esAuto INTEGER DEFAULT 0,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Tabla de entregas
    CREATE TABLE IF NOT EXISTS entregas (
      id TEXT PRIMARY KEY,
      destino TEXT NOT NULL,
      fechaCreacion TEXT,
      estado TEXT DEFAULT 'abierta',
      items TEXT,
      creadoPor TEXT,
      pedidoId TEXT,
      notas TEXT,
      darSeguimiento INTEGER DEFAULT 0,
      esAuto INTEGER DEFAULT 0,
      esMultiple INTEGER DEFAULT 0,
      ultimaModificacion TEXT,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Tabla de usuarios
    CREATE TABLE IF NOT EXISTS usuarios (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      tipo TEXT DEFAULT 'user',
      pushToken TEXT,
      email TEXT,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Tabla de history
    CREATE TABLE IF NOT EXISTS history (
      id TEXT PRIMARY KEY,
      id_med TEXT,
      nombre TEXT,
      fecha TEXT,
      user TEXT,
      movimiento TEXT,
      cantidad INTEGER,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Tabla de categorías (nombre -> ubicación física en la farmacia)
    CREATE TABLE IF NOT EXISTS categorias (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      ubicacion TEXT,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Catálogo de ubicaciones físicas (Caja 3-7, Estante 4, etc.) - evita
    -- que la misma ubicación se escriba de formas distintas ("Caja 3-7" vs
    -- "CJ 3-7") al ser un selector, no texto libre.
    CREATE TABLE IF NOT EXISTS ubicaciones (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      updated TEXT,
      _syncStatus TEXT DEFAULT 'synced',
      _pendingOp TEXT
    );

    -- Catálogo de México (COFEPRIS) - se reemplaza completo cada vez que un
    -- admin importa el archivo nuevo (cada ~6 meses). Es solo de consulta
    -- para sugerir categoría al registrar - nunca se edita a mano.
    CREATE TABLE IF NOT EXISTS catalogo_mexico (
      id TEXT PRIMARY KEY,
      nombre TEXT NOT NULL,
      generico TEXT,
      presentacion TEXT,
      categoria TEXT,
      updated TEXT
    );

    -- Traduce cada categoría cruda de México a una categoría propia ya
    -- existente. Si categoria_propia es NULL, significa que esa categoría de
    -- México se agregó tal cual (tiene su propia fila en 'categorias'), sin
    -- necesitar traducción. Una fila aquí = "ya fue revisada por un admin",
    -- así el próximo import cada 6 meses no vuelve a preguntar por las que
    -- no cambiaron.
    CREATE TABLE IF NOT EXISTS categoria_equivalencias (
      categoria_mexico TEXT PRIMARY KEY,
      categoria_propia TEXT,
      updated TEXT
    );

    -- Índices para rendimiento
    CREATE INDEX IF NOT EXISTS idx_medicamentos_nombre ON medicamentos(nombre);
    CREATE INDEX IF NOT EXISTS idx_catalogo_mexico_nombre ON catalogo_mexico(nombre);
    CREATE INDEX IF NOT EXISTS idx_medicamentos_activo ON medicamentos(activo);
    CREATE INDEX IF NOT EXISTS idx_pedidos_atendido ON pedidos(atendido);
    CREATE INDEX IF NOT EXISTS idx_entregas_estado ON entregas(estado);
    CREATE INDEX IF NOT EXISTS idx_entregas_pedidoId ON entregas(pedidoId);
    CREATE INDEX IF NOT EXISTS idx_history_fecha ON history(fecha);
    CREATE INDEX IF NOT EXISTS idx_categorias_nombre ON categorias(nombre);
  `);

  // Migración real: agrega columnas que falten en bases de datos que ya
  // existían en el celular ANTES de que estas columnas se agregaran al
  // esquema (CREATE TABLE IF NOT EXISTS no hace nada si la tabla ya existe,
  // así que sin esto una BD vieja se queda atascada sin las columnas
  // nuevas y truena al intentar usarlas).
  await ejecutarMigraciones(dbInstance);
};

const ensureColumn = async (dbInstance, tabla, columna, definicionSQL) => {
  try {
    const cols = await dbInstance.getAllAsync(`PRAGMA table_info(${tabla})`);
    const existe = cols.some((c) => c.name === columna);
    if (!existe) {
      await dbInstance.execAsync(`ALTER TABLE ${tabla} ADD COLUMN ${columna} ${definicionSQL}`);
      console.log(`🔧 Migración: agregada columna "${columna}" a "${tabla}"`);
    }
  } catch (error) {
    console.error(`❌ Error migrando columna ${columna} en ${tabla}:`, error);
  }
};

const ejecutarMigraciones = async (dbInstance) => {
  // medicamentos: columnas agregadas después de la creación original de la tabla
  await ensureColumn(dbInstance, 'medicamentos', 'audio', 'TEXT');
  await ensureColumn(dbInstance, 'medicamentos', 'fechaEdicion', 'TEXT');
  await ensureColumn(dbInstance, 'medicamentos', 'editadoPor', 'TEXT');
  await ensureColumn(dbInstance, 'medicamentos', 'fechaReactivacion', 'TEXT');
  await ensureColumn(dbInstance, 'medicamentos', 'reactivadoPor', 'TEXT');
  // usuarios: token de push (notificaciones)
  await ensureColumn(dbInstance, 'usuarios', 'pushToken', 'TEXT');
  await ensureColumn(dbInstance, 'usuarios', 'email', 'TEXT');
  // entregas: seguimiento diario de mensajero
  await ensureColumn(dbInstance, 'entregas', 'darSeguimiento', 'INTEGER DEFAULT 0');
  await ensureColumn(dbInstance, 'entregas', 'esAuto', 'INTEGER DEFAULT 0');
  await ensureColumn(dbInstance, 'entregas', 'esMultiple', 'INTEGER DEFAULT 0');
  await ensureColumn(dbInstance, 'pedidos', 'esAuto', 'INTEGER DEFAULT 0');
};

export const getDb = async () => {
  if (!db) await initDatabase();
  return db;
};

// ¿Existe la fila (aunque esté borrada)? Para decidir INSERT o UPDATE.
const existeFila = async (dbInstance, tabla, id) => {
  const row = await dbInstance.getFirstAsync(`SELECT id FROM ${tabla} WHERE id = ?`, [id]);
  return !!row;
};

// Borrado marcado: el registro queda con _deleted = 1 (no desaparece), así
// el borrado viaja a los demás celulares al sincronizar.
const borrarMarcado = async (tabla, id) => {
  const dbInstance = await getDb();
  await dbInstance.runAsync(`UPDATE ${tabla} SET _deleted = 1 WHERE id = ?`, [id]);
};

// ─────────────────────────────────────────────────────────────
// FUNCIONES DE RESPALDO
// ─────────────────────────────────────────────────────────────
const getBackupPath = (filename) => {
  const baseDir = FileSystem.documentDirectory;
  return `${baseDir}${filename}`;
};

export const exportDatabaseToFile = async (filename) => {
  try {
    const dbInstance = await getDb();
    await dbInstance.execAsync('PRAGMA wal_checkpoint;');
    const sqlitePath = `${FileSystem.documentDirectory}SQLite/farmacia.db`;
    const backupPath = getBackupPath(filename);
    await FileSystem.copyAsync({
      from: sqlitePath,
      to: backupPath,
    });
    console.log(`📁 Base de datos exportada a: ${backupPath}`);
    return backupPath;
  } catch (error) {
    console.error('❌ Error exportando base de datos:', error);
    return null;
  }
};

export const importDatabaseFromFile = async (fileUri) => {
  try {
    const dbInstance = await getDb();
    await dbInstance.closeAsync();
    db = null;
    const sqlitePath = `${FileSystem.documentDirectory}SQLite/farmacia.db`;

    // FileSystem.copyAsync falla si el destino ya existe (y farmacia.db
    // SIEMPRE existe, porque initDatabase() ya lo creó al arrancar la app).
    // Hay que borrar el archivo destino (y sus sidecars de WAL, si los hay)
    // antes de copiar encima.
    for (const suffix of ['', '-wal', '-shm']) {
      await FileSystem.deleteAsync(`${sqlitePath}${suffix}`, { idempotent: true });
    }

    await FileSystem.copyAsync({
      from: fileUri,
      to: sqlitePath,
    });
    await initDatabase();
    console.log(`📥 Base de datos importada desde: ${fileUri}`);
    return true;
  } catch (error) {
    console.error('❌ Error importando base de datos:', error);
    return false;
  }
};

// ─────────────────────────────────────────────────────────────
// MEDICAMENTOS
// ─────────────────────────────────────────────────────────────
// Normaliza el registro que sale de SQLite (activo: 0/1 -> boolean) para que
// el resto de la app pueda seguir comparando con === true / === false
// exactamente como lo hacía con los datos de PocketBase.
const normalizeMedicamento = (row) => {
  if (!row) return row;
  return { ...row, activo: row.activo === 1 || row.activo === true };
};

export const getAllMedicamentos = async (activo = null) => {
  const dbInstance = await getDb();
  let query = 'SELECT * FROM medicamentos WHERE _deleted = 0';
  const params = [];
  if (activo !== null) {
    query += ' AND activo = ?';
    params.push(activo ? 1 : 0);
  }
  query += ' ORDER BY nombre';
  const rows = await dbInstance.getAllAsync(query, params);
  return rows.map(normalizeMedicamento);
};

// Lista SIN las columnas pesadas (imagen/audio en base64, a veces varios MB
// por fila). Para pantallas de lista: en teléfonos modestos cargar todo con
// SELECT * era lo que volvía lenta la vista de inactivos. El detalle pide la
// fila completa con getMedicamentoById al abrir un medicamento.
export const getAllMedicamentosLiviano = async (activo = null) => {
  const dbInstance = await getDb();
  let query = `SELECT id, nombre, presentacion, categoria, cantidad, vencimiento,
    fechaRegistro, activo, fechaBaja, userName, userId, ubicacion, fechaEdicion,
    editadoPor, fechaReactivacion, reactivadoPor, updated,
    (imagen IS NOT NULL AND imagen != '') AS tieneImagen
    FROM medicamentos WHERE _deleted = 0`;
  const params = [];
  if (activo !== null) {
    query += ' AND activo = ?';
    params.push(activo ? 1 : 0);
  }
  query += ' ORDER BY fechaRegistro DESC';
  const rows = await dbInstance.getAllAsync(query, params);
  return rows.map(normalizeMedicamento);
};

export const getMedicamentoById = async (id) => {
  const dbInstance = await getDb();
  const row = await dbInstance.getFirstAsync('SELECT * FROM medicamentos WHERE id = ? AND _deleted = 0', [id]);
  return normalizeMedicamento(row);
};

export const saveMedicamento = async (medicamento, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const exists = await existeFila(dbInstance, 'medicamentos', medicamento.id);

  const data = {
    id: medicamento.id,
    nombre: medicamento.nombre,
    presentacion: medicamento.presentacion || '',
    categoria: medicamento.categoria || '',
    cantidad: medicamento.cantidad || 0,
    vencimiento: medicamento.vencimiento || '',
    imagen: medicamento.imagen || null,
    audio: medicamento.audio || null,
    fechaRegistro: medicamento.fechaRegistro || now,
    activo: medicamento.activo !== false ? 1 : 0,
    fechaBaja: medicamento.fechaBaja || null,
    userName: medicamento.userName || '',
    userId: medicamento.userId || '',
    ubicacion: medicamento.ubicacion || '',
    fechaEdicion: medicamento.fechaEdicion || null,
    editadoPor: medicamento.editadoPor || null,
    fechaReactivacion: medicamento.fechaReactivacion || null,
    reactivadoPor: medicamento.reactivadoPor || null,
    updated: now,
    _syncStatus: syncStatus,
    _pendingOp: pendingOp,
  };

  if (exists) {
    await dbInstance.runAsync(
      `UPDATE medicamentos SET 
        nombre = ?, presentacion = ?, categoria = ?, cantidad = ?,
        vencimiento = ?, imagen = ?, audio = ?, fechaRegistro = ?, activo = ?,
        fechaBaja = ?, userName = ?, userId = ?, ubicacion = ?,
        fechaEdicion = ?, editadoPor = ?, fechaReactivacion = ?, reactivadoPor = ?,
        updated = ?, _syncStatus = ?, _pendingOp = ?
      WHERE id = ?`,
      [
        data.nombre,
        data.presentacion,
        data.categoria,
        data.cantidad,
        data.vencimiento,
        data.imagen,
        data.audio,
        data.fechaRegistro,
        data.activo,
        data.fechaBaja,
        data.userName,
        data.userId,
        data.ubicacion,
        data.fechaEdicion,
        data.editadoPor,
        data.fechaReactivacion,
        data.reactivadoPor,
        data.updated,
        data._syncStatus,
        data._pendingOp,
        data.id,
      ]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO medicamentos (
        id, nombre, presentacion, categoria, cantidad, vencimiento, imagen, audio,
        fechaRegistro, activo, fechaBaja, userName, userId, ubicacion,
        fechaEdicion, editadoPor, fechaReactivacion, reactivadoPor,
        updated, _syncStatus, _pendingOp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        data.id,
        data.nombre,
        data.presentacion,
        data.categoria,
        data.cantidad,
        data.vencimiento,
        data.imagen,
        data.audio,
        data.fechaRegistro,
        data.activo,
        data.fechaBaja,
        data.userName,
        data.userId,
        data.ubicacion,
        data.fechaEdicion,
        data.editadoPor,
        data.fechaReactivacion,
        data.reactivadoPor,
        data.updated,
        data._syncStatus,
        data._pendingOp,
      ]
    );
  }
  return medicamento;
};

export const deleteMedicamento = async (id) => {
  await borrarMarcado('medicamentos', id);
};

// ─────────────────────────────────────────────────────────────
// PEDIDOS
// ─────────────────────────────────────────────────────────────
const normalizePedido = (row) => {
  if (!row) return row;
  return {
    ...row,
    atendido: row.atendido === 1 || row.atendido === true,
    esAuto: row.esAuto === 1 || row.esAuto === true,
    medicamentosSolicitados: row.medicamentosSolicitados
      ? JSON.parse(row.medicamentosSolicitados)
      : [],
    entregasRealizadas: row.entregasRealizadas ? JSON.parse(row.entregasRealizadas) : [],
  };
};

export const getAllPedidos = async () => {
  const dbInstance = await getDb();
  const result = await dbInstance.getAllAsync('SELECT * FROM pedidos WHERE _deleted = 0 ORDER BY fechaPedido DESC');
  return result.map(normalizePedido);
};

export const getPedidoById = async (id) => {
  const dbInstance = await getDb();
  const row = await dbInstance.getFirstAsync('SELECT * FROM pedidos WHERE id = ? AND _deleted = 0', [id]);
  return normalizePedido(row);
};

export const savePedido = async (pedido, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const exists = await existeFila(dbInstance, 'pedidos', pedido.id);

  const medicamentosSolicitados = JSON.stringify(pedido.medicamentosSolicitados || []);
  const entregasRealizadas = JSON.stringify(pedido.entregasRealizadas || []);

  if (exists) {
    await dbInstance.runAsync(
      `UPDATE pedidos SET 
        nombreSolicitante = ?, lugarResidencia = ?, telefonoContacto = ?,
        notas = ?, medicamentosSolicitados = ?, atendido = ?,
        entregasRealizadas = ?, fechaPedido = ?, fechaAtencion = ?,
        creadoPor = ?, atendidoPor = ?, esAuto = ?, updated = ?, _syncStatus = ?, _pendingOp = ?
      WHERE id = ?`,
      [
        pedido.nombreSolicitante,
        pedido.lugarResidencia || '',
        pedido.telefonoContacto || '',
        pedido.notas || '',
        medicamentosSolicitados,
        pedido.atendido ? 1 : 0,
        entregasRealizadas,
        pedido.fechaPedido || now,
        pedido.fechaAtencion || null,
        pedido.creadoPor || '',
        pedido.atendidoPor || '',
        pedido.esAuto ? 1 : 0,
        now,
        syncStatus,
        pendingOp,
        pedido.id,
      ]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO pedidos (
        id, nombreSolicitante, lugarResidencia, telefonoContacto, notas,
        medicamentosSolicitados, atendido, entregasRealizadas, fechaPedido,
        fechaAtencion, creadoPor, atendidoPor, esAuto, updated, _syncStatus, _pendingOp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        pedido.id,
        pedido.nombreSolicitante,
        pedido.lugarResidencia || '',
        pedido.telefonoContacto || '',
        pedido.notas || '',
        medicamentosSolicitados,
        pedido.atendido ? 1 : 0,
        entregasRealizadas,
        pedido.fechaPedido || now,
        pedido.fechaAtencion || null,
        pedido.creadoPor || '',
        pedido.atendidoPor || '',
        pedido.esAuto ? 1 : 0,
        now,
        syncStatus,
        pendingOp,
      ]
    );
  }
  return pedido;
};

export const deletePedido = async (id) => {
  await borrarMarcado('pedidos', id);
};

// ─────────────────────────────────────────────────────────────
// ENTREGAS
// ─────────────────────────────────────────────────────────────
export const getAllEntregas = async () => {
  const dbInstance = await getDb();
  const result = await dbInstance.getAllAsync('SELECT * FROM entregas WHERE _deleted = 0 ORDER BY fechaCreacion DESC');
  return result.map((e) => ({
    ...e,
    items: e.items ? JSON.parse(e.items) : [],
    darSeguimiento: e.darSeguimiento === 1 || e.darSeguimiento === true,
    esAuto: e.esAuto === 1 || e.esAuto === true,
    esMultiple: e.esMultiple === 1 || e.esMultiple === true,
  }));
};

export const getEntregaById = async (id) => {
  const dbInstance = await getDb();
  const row = await dbInstance.getFirstAsync('SELECT * FROM entregas WHERE id = ? AND _deleted = 0', [id]);
  if (!row) return row;
  return {
    ...row,
    items: row.items ? JSON.parse(row.items) : [],
    darSeguimiento: row.darSeguimiento === 1 || row.darSeguimiento === true,
    esAuto: row.esAuto === 1 || row.esAuto === true,
    esMultiple: row.esMultiple === 1 || row.esMultiple === true,
  };
};

export const saveEntrega = async (entrega, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const exists = await existeFila(dbInstance, 'entregas', entrega.id);
  const items = JSON.stringify(entrega.items || []);

  if (exists) {
    await dbInstance.runAsync(
      `UPDATE entregas SET 
        destino = ?, fechaCreacion = ?, estado = ?, items = ?,
        creadoPor = ?, pedidoId = ?, notas = ?, darSeguimiento = ?, esAuto = ?, esMultiple = ?,
        ultimaModificacion = ?,
        updated = ?, _syncStatus = ?, _pendingOp = ?
      WHERE id = ?`,
      [
        entrega.destino,
        entrega.fechaCreacion || now,
        entrega.estado || 'abierta',
        items,
        entrega.creadoPor || '',
        entrega.pedidoId || null,
        entrega.notas || '',
        entrega.darSeguimiento ? 1 : 0,
        entrega.esAuto ? 1 : 0,
        entrega.esMultiple ? 1 : 0,
        entrega.ultimaModificacion || now,
        now,
        syncStatus,
        pendingOp,
        entrega.id,
      ]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO entregas (
        id, destino, fechaCreacion, estado, items, creadoPor, pedidoId,
        notas, darSeguimiento, esAuto, esMultiple, ultimaModificacion, updated, _syncStatus, _pendingOp
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        entrega.id,
        entrega.destino,
        entrega.fechaCreacion || now,
        entrega.estado || 'abierta',
        items,
        entrega.creadoPor || '',
        entrega.pedidoId || null,
        entrega.notas || '',
        entrega.darSeguimiento ? 1 : 0,
        entrega.esAuto ? 1 : 0,
        entrega.esMultiple ? 1 : 0,
        entrega.ultimaModificacion || now,
        now,
        syncStatus,
        pendingOp,
      ]
    );
  }
  return entrega;
};

export const deleteEntrega = async (id) => {
  await borrarMarcado('entregas', id);
};

// ─────────────────────────────────────────────────────────────
// USUARIOS
// ─────────────────────────────────────────────────────────────
export const getAllUsuarios = async () => {
  const dbInstance = await getDb();
  return await dbInstance.getAllAsync('SELECT * FROM usuarios WHERE _deleted = 0 ORDER BY nombre');
};

export const getUsuarioById = async (id) => {
  const dbInstance = await getDb();
  return await dbInstance.getFirstAsync('SELECT * FROM usuarios WHERE id = ? AND _deleted = 0', [id]);
};

// Búsqueda case-insensitive por nombre, usada en el login local
export const getUsuarioByNombre = async (nombre) => {
  const dbInstance = await getDb();
  return await dbInstance.getFirstAsync(
    'SELECT * FROM usuarios WHERE LOWER(nombre) = LOWER(?) AND _deleted = 0',
    [nombre]
  );
};

export const saveUsuario = async (usuario, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const exists = await existeFila(dbInstance, 'usuarios', usuario.id);

  if (exists) {
    await dbInstance.runAsync(
      `UPDATE usuarios SET nombre = ?, tipo = ?, pushToken = ?, email = ?, updated = ?, _syncStatus = ?, _pendingOp = ? WHERE id = ?`,
      [
        usuario.nombre,
        usuario.tipo || 'user',
        usuario.pushToken || null,
        usuario.email || null,
        now,
        syncStatus,
        pendingOp,
        usuario.id,
      ]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO usuarios (id, nombre, tipo, pushToken, email, updated, _syncStatus, _pendingOp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        usuario.id,
        usuario.nombre,
        usuario.tipo || 'user',
        usuario.pushToken || null,
        usuario.email || null,
        now,
        syncStatus,
        pendingOp,
      ]
    );
  }
  return usuario;
};

export const deleteUsuario = async (id) => {
  await borrarMarcado('usuarios', id);
};

// ─────────────────────────────────────────────────────────────
// HISTORY
// ─────────────────────────────────────────────────────────────
export const getAllHistory = async () => {
  const dbInstance = await getDb();
  return await dbInstance.getAllAsync('SELECT * FROM history WHERE _deleted = 0 ORDER BY fecha DESC');
};

export const saveHistory = async (historyItem, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();

  await dbInstance.runAsync(
    `INSERT INTO history (id, id_med, nombre, fecha, user, movimiento, cantidad, updated, _syncStatus, _pendingOp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      historyItem.id || `${Date.now()}_${Math.random()}`,
      historyItem.id_med,
      historyItem.nombre || '',
      historyItem.fecha || now,
      historyItem.user || '',
      historyItem.movimiento || '',
      historyItem.cantidad || 0,
      now,
      syncStatus,
      pendingOp,
    ]
  );
  return historyItem;
};

// ─────────────────────────────────────────────────────────────
// CATEGORIAS
// ─────────────────────────────────────────────────────────────
export const getAllCategorias = async () => {
  const dbInstance = await getDb();
  return await dbInstance.getAllAsync('SELECT * FROM categorias WHERE _deleted = 0 ORDER BY nombre');
};

export const deleteCategoria = async (id) => {
  await borrarMarcado('categorias', id);
};

// Al renombrar una categoría, actualiza en cascada todos los medicamentos
// que ya la tenían guardada como texto (y las equivalencias de México que
// apuntaban a ese nombre) - si no, se quedan "congelados" con el nombre
// viejo, sin encontrar su ubicación ni aparecer bien en los selectores.
// Devuelve cuántos medicamentos se actualizaron.
export const renombrarCategoriaEnTodaLaData = async (nombreViejo, nombreNuevo) => {
  if (!nombreViejo || !nombreNuevo || nombreViejo === nombreNuevo) return 0;
  const dbInstance = await getDb();
  const result = await dbInstance.runAsync(
    'UPDATE medicamentos SET categoria = ? WHERE categoria = ?',
    [nombreNuevo, nombreViejo]
  );
  await dbInstance.runAsync(
    'UPDATE categoria_equivalencias SET categoria_propia = ? WHERE categoria_propia = ?',
    [nombreNuevo, nombreViejo]
  );
  return result.changes || 0;
};

// Catálogo de ubicaciones físicas - mismo patrón que categorías
export const getAllUbicaciones = async () => {
  const dbInstance = await getDb();
  return await dbInstance.getAllAsync('SELECT * FROM ubicaciones WHERE _deleted = 0 ORDER BY nombre');
};

export const getUbicacionByNombre = async (nombre) => {
  const dbInstance = await getDb();
  return await dbInstance.getFirstAsync(
    'SELECT * FROM ubicaciones WHERE LOWER(nombre) = LOWER(?) AND _deleted = 0',
    [nombre]
  );
};

export const saveUbicacion = async (ubicacion, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const existing = await dbInstance.getFirstAsync('SELECT id FROM ubicaciones WHERE id = ?', [
    ubicacion.id,
  ]);

  if (existing) {
    await dbInstance.runAsync(
      `UPDATE ubicaciones SET nombre = ?, updated = ?, _syncStatus = ?, _pendingOp = ? WHERE id = ?`,
      [ubicacion.nombre, now, syncStatus, pendingOp, ubicacion.id]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO ubicaciones (id, nombre, updated, _syncStatus, _pendingOp) VALUES (?, ?, ?, ?, ?)`,
      [ubicacion.id, ubicacion.nombre, now, syncStatus, pendingOp]
    );
  }
  return ubicacion;
};

export const deleteUbicacion = async (id) => {
  await borrarMarcado('ubicaciones', id);
};

export const getCategoriaByNombre = async (nombre) => {
  const dbInstance = await getDb();
  return await dbInstance.getFirstAsync(
    'SELECT * FROM categorias WHERE LOWER(nombre) = LOWER(?) AND _deleted = 0',
    [nombre]
  );
};

export const saveCategoria = async (categoria, syncStatus = 'synced', pendingOp = null) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  const existing = await dbInstance.getFirstAsync('SELECT id FROM categorias WHERE id = ?', [
    categoria.id,
  ]);

  if (existing) {
    await dbInstance.runAsync(
      `UPDATE categorias SET nombre = ?, ubicacion = ?, updated = ?, _syncStatus = ?, _pendingOp = ? WHERE id = ?`,
      [categoria.nombre, categoria.ubicacion || '', now, syncStatus, pendingOp, categoria.id]
    );
  } else {
    await dbInstance.runAsync(
      `INSERT INTO categorias (id, nombre, ubicacion, updated, _syncStatus, _pendingOp) VALUES (?, ?, ?, ?, ?, ?)`,
      [categoria.id, categoria.nombre, categoria.ubicacion || '', now, syncStatus, pendingOp]
    );
  }
  return categoria;
};

// ─────────────────────────────────────────────────────────────
// CATÁLOGO DE MÉXICO (COFEPRIS) - solo consulta, se reemplaza completo
// cada vez que un admin importa el archivo nuevo (cada ~6 meses)
// ─────────────────────────────────────────────────────────────

// Reemplaza TODO el contenido de catalogo_mexico de una sola vez. 'filas'
// es un array de { nombre, generico, presentacion, categoria }. Usa una
// transacción - sin esto, 10,000 inserciones una por una sería muy lento.
export const reemplazarCatalogoMexico = async (filas) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  await dbInstance.withTransactionAsync(async () => {
    await dbInstance.runAsync('DELETE FROM catalogo_mexico');
    for (const fila of filas) {
      await dbInstance.runAsync(
        `INSERT INTO catalogo_mexico (id, nombre, generico, presentacion, categoria, updated) VALUES (?, ?, ?, ?, ?, ?)`,
        [
          Date.now().toString() + Math.random().toString(36).substring(2, 8),
          fila.nombre,
          fila.generico || '',
          fila.presentacion || '',
          fila.categoria || '',
          now,
        ]
      );
    }
    // Fecha de esta importación: al sincronizar gana el catálogo más nuevo
    await setMeta(dbInstance, 'catalogo_mexico_fecha', now);
  });
  return filas.length;
};

// Busca por nombre parecido (mismo criterio simple que ya usa
// categoriaSimilar.js para el propio inventario - contiene, sin acentos ni
// mayúsculas). Devuelve el primer match con categoría no vacía, o null.
export const buscarEnCatalogoMexico = async (nombreBuscado) => {
  const dbInstance = await getDb();
  const norm = (t) =>
    (t || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  const normalizado = norm(nombreBuscado);
  if (!normalizado) return null;

  const candidatos = await dbInstance.getAllAsync(
    `SELECT nombre, generico, presentacion, categoria FROM catalogo_mexico WHERE categoria != ''`
  );

  // Categoría más frecuente entre los candidatos (un mismo genérico aparece
  // muchas veces, una por marca/presentación; gana la que más se repite).
  const masFrecuente = (lista) => {
    const cuenta = new Map();
    for (const c of lista) cuenta.set(c.categoria, (cuenta.get(c.categoria) || 0) + 1);
    let mejor = null;
    let max = 0;
    for (const [cat, n] of cuenta) {
      if (n > max) {
        max = n;
        mejor = cat;
      }
    }
    return lista.find((c) => c.categoria === mejor) || null;
  };

  // 1) Nombre IGUAL (sin acentos/mayúsculas). Es lo más fiable.
  const exactos = candidatos.filter((c) => norm(c.nombre) === normalizado);
  if (exactos.length) return masFrecuente(exactos);

  // 2) Nombre contenido, pero solo contra fármacos de UN ingrediente: un
  // combinado ("AMPICILINA / METAMIZOL / ...") no debe decidir la categoría
  // de la Ampicilina sola. Se ignoran nombres de catálogo muy cortos.
  const simples = candidatos.filter((c) => {
    const n = norm(c.nombre);
    if (n.length < 5 || n.includes('/')) return false;
    return n.includes(normalizado) || normalizado.includes(n);
  });
  if (simples.length) return masFrecuente(simples);

  return null;
};

export const contarCatalogoMexico = async () => {
  const dbInstance = await getDb();
  const result = await dbInstance.getFirstAsync('SELECT COUNT(*) as count FROM catalogo_mexico');
  return result?.count || 0;
};

// Lista de categorías únicas realmente cargadas del catálogo de México -
// para que la IA elija entre las de verdad, no ejemplos libres inventados.
export const obtenerCategoriasMexicoDisponibles = async () => {
  const dbInstance = await getDb();
  const rows = await dbInstance.getAllAsync(
    `SELECT DISTINCT categoria FROM catalogo_mexico WHERE categoria != '' ORDER BY categoria`
  );
  return rows.map((r) => r.categoria);
};

// Lista completa del catálogo de México - para el selector de medicamentos
// de Pedidos (que ahora se arma desde aquí, no desde el inventario propio).
export const listarCatalogoMexico = async () => {
  const dbInstance = await getDb();
  return await dbInstance.getAllAsync(
    `SELECT id, nombre, generico, presentacion, categoria FROM catalogo_mexico ORDER BY nombre`
  );
};

// ─────────────────────────────────────────────────────────────
// EQUIVALENCIAS DE CATEGORÍA (México -> propia)
// ─────────────────────────────────────────────────────────────

// Trae las categorías crudas de México que YA fueron revisadas antes (en un
// import anterior) - para no volver a preguntar por las que no cambiaron.
export const obtenerCategoriasMexicoRevisadas = async () => {
  const dbInstance = await getDb();
  const rows = await dbInstance.getAllAsync('SELECT categoria_mexico FROM categoria_equivalencias');
  return new Set(rows.map((r) => r.categoria_mexico));
};

// Guarda las decisiones de la revisión (2-B): para cada categoría de
// México revisada, o bien 'categoriaPropia' (equivalente a una ya
// existente) o null (se agregó tal cual, sin traducción).
export const guardarEquivalenciasCategorias = async (decisiones) => {
  const dbInstance = await getDb();
  const now = new Date().toISOString();
  await dbInstance.withTransactionAsync(async () => {
    for (const { categoriaMexico, categoriaPropia } of decisiones) {
      await dbInstance.runAsync(
        // Upsert (no INSERT OR REPLACE): así el registro conserva su versión
        // de sincronización en vez de nacer de nuevo
        `INSERT INTO categoria_equivalencias (categoria_mexico, categoria_propia, updated) VALUES (?, ?, ?)
         ON CONFLICT(categoria_mexico) DO UPDATE SET
           categoria_propia = excluded.categoria_propia, updated = excluded.updated, _deleted = 0`,
        [categoriaMexico, categoriaPropia || null, now]
      );
    }
  });
};

// Traduce una categoría cruda de México a la categoría propia
// correspondiente - o la deja igual si no tiene traducción (se agregó tal
// cual como su propia categoría).
export const traducirCategoriaMexico = async (categoriaMexico) => {
  if (!categoriaMexico) return categoriaMexico;
  const dbInstance = await getDb();
  const row = await dbInstance.getFirstAsync(
    'SELECT categoria_propia FROM categoria_equivalencias WHERE categoria_mexico = ?',
    [categoriaMexico]
  );
  if (row && row.categoria_propia) return row.categoria_propia;
  return categoriaMexico;
};

// ─────────────────────────────────────────────────────────────
// VERIFICACIÓN
// ─────────────────────────────────────────────────────────────
export const checkTablesStatus = async () => {
  const dbInstance = await getDb();
  const tables = ['medicamentos', 'pedidos', 'entregas', 'usuarios', 'history', 'categorias'];
  const status = {};
  for (const table of tables) {
    const result = await dbInstance.getFirstAsync(
      `SELECT COUNT(*) as count FROM ${table} WHERE _deleted = 0`
    );
    status[table] = result?.count || 0;
  }
  console.log('📊 Estado de tablas:', status);
  return status;
};

// ─────────────────────────────────────────────────────────────
// COPIAS PARA LA SINCRONIZACIÓN CON MERGE
// ─────────────────────────────────────────────────────────────
const SQLITE_DIR = () => `${FileSystem.documentDirectory}SQLite/`;
const sinEsquemaFile = (uri) => uri.replace(/^file:\/\//, '');

const borrarArchivoDb = async (nombre) => {
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await FileSystem.deleteAsync(`${SQLITE_DIR()}${nombre}${suffix}`, { idempotent: true });
  }
};

// Abre (solo para leer y unir) otra copia de la BD: la descargada del
// servidor o un archivo recibido por Bluetooth/USB. La pone al día con el
// esquema actual (tablas y columnas que le falten) sin tocar el original.
export const abrirCopiaParaMerge = async (fileUri, nombre = 'sync_remoto.db') => {
  await borrarArchivoDb(nombre);
  await FileSystem.copyAsync({ from: fileUri, to: `${SQLITE_DIR()}${nombre}` });
  const copia = await SQLite.openDatabaseAsync(nombre);
  await crearTablas(copia);
  await prepararEsquemaSync(copia, { crearTriggers: false });
  return copia;
};

export const cerrarCopiaParaMerge = async (copia, nombre = 'sync_remoto.db') => {
  try {
    await copia?.closeAsync();
  } catch (e) {
    console.warn('No se pudo cerrar la copia:', e);
  }
  await borrarArchivoDb(nombre);
};

// Prepara el archivo que se sube al servidor: una copia consistente de la
// BD de este celular con todos los registros marcados como sincronizados
// (así quien la descargue no ve "cambios pendientes" ajenos).
export const crearCopiaParaSubir = async () => {
  const nombre = 'sync_subida.db';
  const dbInstance = await getDb();
  await borrarArchivoDb(nombre);
  const destino = `${SQLITE_DIR()}${nombre}`;
  try {
    // VACUUM INTO hace una copia consistente (incluye lo que esté en el WAL)
    await dbInstance.execAsync(`VACUUM INTO '${sinEsquemaFile(destino).replace(/'/g, "''")}'`);
  } catch (e) {
    console.warn('VACUUM INTO no disponible, se copia el archivo:', e);
    await dbInstance.execAsync('PRAGMA wal_checkpoint(TRUNCATE);');
    await FileSystem.copyAsync({ from: `${SQLITE_DIR()}farmacia.db`, to: destino });
  }
  const copia = await SQLite.openDatabaseAsync(nombre);
  try {
    await marcarTodoSincronizado(copia);
    await copia.execAsync('PRAGMA wal_checkpoint(TRUNCATE);');
  } finally {
    await copia.closeAsync();
  }
  return destino;
};

// Tras una subida exitosa, la BD de este celular queda sin cambios pendientes
export const marcarLocalSincronizado = async () => {
  const dbInstance = await getDb();
  await marcarTodoSincronizado(dbInstance);
};

export const contarCambiosPendientes = async () => {
  const dbInstance = await getDb();
  return await contarCambiosLocales(dbInstance);
};
