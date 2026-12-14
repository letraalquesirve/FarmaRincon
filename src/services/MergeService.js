// src/services/MergeService.js
//
// Une (merge) la BD de este celular con otra copia de FarmaRincón (la del
// servidor, o un archivo pasado por Bluetooth/USB), registro por registro.
//
// Para cada registro (mismo id en las dos copias):
//   - Solo cambió en la otra copia  -> se toma el de la otra copia.
//   - Solo cambió en este celular   -> se queda el de este celular.
//   - Cambió en las dos y quedaron distintos -> CHOQUE: se le muestran las
//     dos versiones al usuario, con la más reciente ya marcada, y él decide.
//     Se compara el registro completo, no campo por campo.
//   - Solo existe en una copia      -> se conserva (nunca se pierde nada;
//     los borrados viajan como "borrado marcado").
//
// No depende de expo: recibe dos conexiones con la API de expo-sqlite
// (getAllAsync, getFirstAsync, runAsync, execAsync, withTransactionAsync).

import {
  TABLAS_SYNC,
  COLUMNAS_NO_COMPARABLES,
  revDe,
  verDeRev,
  tablaExiste,
  getMeta,
  setMeta,
  sinMarcarCambios,
} from './syncEsquema';

const META_COLS = '_ver, _dev, _mod, _dirty, _base, _deleted';

const columnasDe = async (dbInstance, tabla) => {
  const cols = await dbInstance.getAllAsync(`PRAGMA table_info(${tabla})`);
  return cols.map((c) => c.name);
};

const leerMetas = async (dbInstance, tabla, clave) => {
  const rows = await dbInstance.getAllAsync(`SELECT ${clave} AS _k, ${META_COLS} FROM ${tabla}`);
  return new Map(rows.map((r) => [String(r._k), r]));
};

const leerFila = (dbInstance, tabla, clave, k) =>
  dbInstance.getFirstAsync(`SELECT * FROM ${tabla} WHERE ${clave} = ?`, [k]);

const normalizar = (col, v) => {
  if (col === '_deleted') return String(Number(v) || 0);
  return v === null || v === undefined ? '' : String(v);
};

export const camposDistintos = (filaA, filaB, columnas, ignorar) =>
  columnas.filter((c) => !ignorar.has(c) && normalizar(c, filaA[c]) !== normalizar(c, filaB[c]));

const esMasNuevo = (a, b) => {
  // ¿La versión a es más nueva que b? Primero por número de versión,
  // y si empatan, por fecha de cambio.
  const va = a._ver || 0;
  const vb = b._ver || 0;
  if (va !== vb) return va > vb;
  return (a._mod || '') >= (b._mod || '');
};

// Compara las dos copias y devuelve el plan, SIN tocar nada todavía.
export const planificarMerge = async (local, remoto) => {
  const plan = {
    tomarRemoto: [], // { tabla, clave, k, rrev }
    conflictos: [], // ver abajo
    columnas: {}, // tabla -> columnas comunes
    catalogo: null, // { fecha } si hay que traer el catálogo de México remoto
    hayQueSubir: false, // este celular tiene algo que el otro no
  };

  for (const { tabla, clave, etiqueta, ignorarAlComparar = [] } of TABLAS_SYNC) {
    if (!(await tablaExiste(local, tabla))) continue;
    if (!(await tablaExiste(remoto, tabla))) {
      plan.hayQueSubir = true;
      continue;
    }

    const colsL = await columnasDe(local, tabla);
    const colsR = await columnasDe(remoto, tabla);
    const columnas = colsL.filter((c) => colsR.includes(c));
    plan.columnas[tabla] = columnas;
    const ignorar = new Set([...COLUMNAS_NO_COMPARABLES, clave, ...ignorarAlComparar]);

    const metasL = await leerMetas(local, tabla, clave);
    const metasR = await leerMetas(remoto, tabla, clave);

    for (const [k, R] of metasR) {
      const rrev = revDe(R);
      const L = metasL.get(k);

      if (!L) {
        plan.tomarRemoto.push({ tabla, clave, k, rrev });
        continue;
      }

      const lrev = revDe(L);
      const nuncaSincronizado = L._dirty === 1 && !L._base;

      if (lrev === rrev && !nuncaSincronizado) continue; // ya son la misma versión

      if (L._dirty === 1) {
        plan.hayQueSubir = true;
        // El servidor sigue en la versión que este celular ya vio: gana lo de aquí
        if (L._base && L._base === rrev) continue;
        // El servidor tiene una versión MÁS VIEJA que la que ya vimos
        // (otra subida se cruzó): lo de aquí no se pierde, se vuelve a subir
        if (L._base && verDeRev(L._base) > (R._ver || 0)) continue;

        // Cambió en los dos lados: comparar el registro completo
        const filaL = await leerFila(local, tabla, clave, k);
        const filaR = await leerFila(remoto, tabla, clave, k);
        const difs = camposDistintos(filaL, filaR, columnas, ignorar);
        if (difs.length === 0) {
          // Quedaron iguales: no hay nada que decidir
          plan.tomarRemoto.push({ tabla, clave, k, rrev });
          continue;
        }
        plan.conflictos.push({
          id: `${tabla}:${k}`,
          tabla,
          clave,
          k,
          etiqueta,
          rrev,
          maxVer: Math.max(L._ver || 0, R._ver || 0),
          local: filaL,
          remoto: filaR,
          campos: difs,
          // El más reciente queda marcado; el usuario decide al final
          sugerido: (filaL._mod || '') >= (filaR._mod || '') ? 'local' : 'remoto',
        });
        continue;
      }

      // Sin cambios aquí desde la última sincronización
      if (L._base && L._base === rrev) continue;
      if (esMasNuevo(R, L)) {
        plan.tomarRemoto.push({ tabla, clave, k, rrev });
      } else {
        // La otra copia trae una versión vieja de este registro: se queda
        // la de aquí y se vuelve a subir
        plan.hayQueSubir = true;
      }
    }

    // Lo que solo existe aquí se sube
    for (const k of metasL.keys()) {
      if (!metasR.has(k)) {
        plan.hayQueSubir = true;
        break;
      }
    }
  }

  // Catálogo de México: no se une registro por registro (se reemplaza
  // completo en cada importación); gana el de la importación más nueva.
  if (
    (await tablaExiste(local, 'catalogo_mexico')) &&
    (await tablaExiste(remoto, 'catalogo_mexico'))
  ) {
    const fechaL = await getMeta(local, 'catalogo_mexico_fecha');
    const fechaR = await getMeta(remoto, 'catalogo_mexico_fecha');
    const nL = (await local.getFirstAsync('SELECT COUNT(*) AS n FROM catalogo_mexico'))?.n || 0;
    const nR = (await remoto.getFirstAsync('SELECT COUNT(*) AS n FROM catalogo_mexico'))?.n || 0;
    const remotoMasNuevo = fechaR && (!fechaL || fechaR > fechaL);
    const localMasNuevo = fechaL && (!fechaR || fechaL > fechaR);
    if (nR > 0 && (remotoMasNuevo || (nL === 0 && !localMasNuevo))) {
      plan.catalogo = { fecha: fechaR };
    } else if (nL > 0 && (localMasNuevo || nR === 0)) {
      plan.hayQueSubir = true;
    }
  }

  return plan;
};

const copiarFila = async (local, tabla, clave, columnas, fila, rrev) => {
  const cols = columnas.filter((c) => c in fila || c === '_dirty' || c === '_base');
  const valores = cols.map((c) => {
    if (c === '_dirty') return 0;
    if (c === '_base') return rrev;
    if (c === '_deleted') return Number(fila[c]) || 0;
    return fila[c] === undefined ? null : fila[c];
  });
  const marcas = cols.map(() => '?').join(', ');
  const actualizar = cols
    .filter((c) => c !== clave)
    .map((c) => `${c} = excluded.${c}`)
    .join(', ');
  await local.runAsync(
    `INSERT INTO ${tabla} (${cols.join(', ')}) VALUES (${marcas})
     ON CONFLICT(${clave}) DO UPDATE SET ${actualizar}`,
    valores
  );
};

// Aplica el plan en la BD local. 'decisiones' es { [conflicto.id]: 'local' | 'remoto' }
// (si falta una decisión se usa la sugerida, la más reciente).
export const aplicarMerge = async (local, remoto, plan, decisiones, deviceId) => {
  const resumen = { recibidos: 0, conflictosLocal: 0, conflictosRemoto: 0, catalogo: false };
  const ahora = new Date().toISOString();

  await local.withTransactionAsync(async () => {
    await sinMarcarCambios(local, async () => {
      for (const { tabla, clave, k, rrev } of plan.tomarRemoto) {
        const fila = await leerFila(remoto, tabla, clave, k);
        if (!fila) continue;
        await copiarFila(local, tabla, clave, plan.columnas[tabla], fila, rrev);
        resumen.recibidos++;
      }

      for (const c of plan.conflictos) {
        const eleccion = decisiones?.[c.id] || c.sugerido;
        if (eleccion === 'remoto') {
          await copiarFila(local, c.tabla, c.clave, plan.columnas[c.tabla], c.remoto, c.rrev);
          resumen.conflictosRemoto++;
        } else {
          // Se queda la de aquí, como versión nueva que supera a las dos
          await local.runAsync(
            `UPDATE ${c.tabla} SET _ver = ?, _dev = ?, _mod = ?, _dirty = 1, _base = ? WHERE ${c.clave} = ?`,
            [c.maxVer + 1, deviceId, ahora, c.rrev, c.k]
          );
          resumen.conflictosLocal++;
        }
      }

      if (plan.catalogo) {
        const colsL = await columnasDe(local, 'catalogo_mexico');
        const colsR = await columnasDe(remoto, 'catalogo_mexico');
        const cols = colsL.filter((c) => colsR.includes(c));
        const filas = await remoto.getAllAsync(`SELECT ${cols.join(', ')} FROM catalogo_mexico`);
        await local.runAsync('DELETE FROM catalogo_mexico');
        const marcas = cols.map(() => '?').join(', ');
        for (const f of filas) {
          await local.runAsync(
            `INSERT INTO catalogo_mexico (${cols.join(', ')}) VALUES (${marcas})`,
            cols.map((c) => (f[c] === undefined ? null : f[c]))
          );
        }
        await setMeta(local, 'catalogo_mexico_fecha', plan.catalogo.fecha || ahora);
        resumen.catalogo = true;
      }
    });
  });

  return resumen;
};
