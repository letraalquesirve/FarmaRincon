// src/services/syncEsquema.js
//
// Esquema de sincronización con merge (sin bloqueo).
//
// Cada registro de las tablas sincronizadas lleva estas columnas extra:
//   _ver     número de versión del registro (sube cada vez que se cambia)
//   _dev     id del celular que hizo el último cambio
//   _mod     fecha/hora (ISO) del último cambio
//   _dirty   1 = cambiado en este celular desde la última sincronización
//   _base    versión del servidor que este celular ya vio ("_ver:_dev")
//   _deleted 1 = borrado (borrado marcado: el registro no desaparece, así
//            el borrado también viaja a los demás celulares)
//
// _ver/_dev/_mod/_dirty se ponen solos con triggers de SQLite, así ninguna
// pantalla tiene que acordarse de marcar nada. Mientras se aplica un merge,
// _sync_meta.aplicando = '1' apaga los triggers (para no marcar como
// "cambio local" lo que viene del servidor).
//
// Funciona igual con cualquier archivo .db de FarmaRincón: el del servidor
// o uno pasado por Bluetooth/USB.

export const TABLAS_SYNC = [
  { tabla: 'medicamentos', clave: 'id', etiqueta: 'Medicamento' },
  { tabla: 'pedidos', clave: 'id', etiqueta: 'Pedido' },
  { tabla: 'entregas', clave: 'id', etiqueta: 'Entrega' },
  // pushToken es de cada celular: no cuenta como cambio en conflicto
  { tabla: 'usuarios', clave: 'id', etiqueta: 'Usuario', ignorarAlComparar: ['pushToken'] },
  { tabla: 'history', clave: 'id', etiqueta: 'Historial' },
  { tabla: 'categorias', clave: 'id', etiqueta: 'Categoría' },
  { tabla: 'ubicaciones', clave: 'id', etiqueta: 'Ubicación' },
  {
    tabla: 'categoria_equivalencias',
    clave: 'categoria_mexico',
    etiqueta: 'Equivalencia de categoría',
  },
];

// Columnas que nunca cuentan al comparar si dos versiones son iguales
export const COLUMNAS_NO_COMPARABLES = [
  'updated',
  '_syncStatus',
  '_pendingOp',
  '_ver',
  '_dev',
  '_mod',
  '_dirty',
  '_base',
];

const AHORA_SQL = "strftime('%Y-%m-%dT%H:%M:%fZ','now')";
const NO_APLICANDO =
  "COALESCE((SELECT valor FROM _sync_meta WHERE clave = 'aplicando'), '0') <> '1'";
const DEVICE_SQL = "(SELECT valor FROM _sync_meta WHERE clave = 'device_id')";

export const revDe = (fila) => (fila ? `${fila._ver || 0}:${fila._dev || ''}` : null);

export const verDeRev = (rev) => {
  if (!rev) return 0;
  const n = parseInt(String(rev).split(':')[0], 10);
  return Number.isFinite(n) ? n : 0;
};

const columnasDe = async (dbInstance, tabla) => {
  const cols = await dbInstance.getAllAsync(`PRAGMA table_info(${tabla})`);
  return cols.map((c) => c.name);
};

export const tablaExiste = async (dbInstance, tabla) => {
  const row = await dbInstance.getFirstAsync(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
    [tabla]
  );
  return !!row;
};

export const setMeta = async (dbInstance, clave, valor) => {
  await dbInstance.runAsync(
    'INSERT INTO _sync_meta (clave, valor) VALUES (?, ?) ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor',
    [clave, valor === null || valor === undefined ? null : String(valor)]
  );
};

export const getMeta = async (dbInstance, clave) => {
  if (!(await tablaExiste(dbInstance, '_sync_meta'))) return null;
  const row = await dbInstance.getFirstAsync('SELECT valor FROM _sync_meta WHERE clave = ?', [
    clave,
  ]);
  return row ? row.valor : null;
};

// Agrega las columnas de sincronización (si faltan), rellena los registros
// viejos y, si se pide, crea los triggers que marcan los cambios locales.
// Se usa en la BD del celular (con triggers) y en la copia descargada del
// servidor (sin triggers, solo para leerla).
export const prepararEsquemaSync = async (dbInstance, { crearTriggers = true } = {}) => {
  await dbInstance.execAsync(
    'CREATE TABLE IF NOT EXISTS _sync_meta (clave TEXT PRIMARY KEY, valor TEXT);'
  );
  await setMeta(dbInstance, 'aplicando', '1');
  try {
    for (const { tabla, clave } of TABLAS_SYNC) {
      if (!(await tablaExiste(dbInstance, tabla))) continue;
      const cols = await columnasDe(dbInstance, tabla);
      const agregar = [
        ['_ver', 'INTEGER DEFAULT 0'],
        ['_dev', 'TEXT'],
        ['_mod', 'TEXT'],
        ['_dirty', 'INTEGER DEFAULT 0'],
        ['_base', 'TEXT'],
        ['_deleted', 'INTEGER DEFAULT 0'],
      ];
      for (const [col, def] of agregar) {
        if (!cols.includes(col)) {
          await dbInstance.execAsync(`ALTER TABLE ${tabla} ADD COLUMN ${col} ${def}`);
        }
      }
      // Registros de antes de la sincronización con merge: versión 1 de
      // origen "legacy", marcados como cambio local sin base. En la primera
      // sincronización se comparan por contenido: si son iguales a los del
      // servidor no hay nada que decidir.
      const tieneUpdated = cols.includes('updated');
      await dbInstance.execAsync(
        `UPDATE ${tabla} SET
          _ver = 1,
          _dev = 'legacy',
          _mod = ${tieneUpdated ? `COALESCE(NULLIF(updated, ''), ${AHORA_SQL})` : AHORA_SQL},
          _dirty = 1,
          _base = NULL,
          _deleted = COALESCE(_deleted, 0)
        WHERE COALESCE(_ver, 0) = 0`
      );
      await dbInstance.execAsync(
        `CREATE INDEX IF NOT EXISTS idx_${tabla}_sync_dirty ON ${tabla}(_dirty)`
      );

      if (crearTriggers) {
        // DROP + CREATE: así un cambio futuro en el trigger se aplica solo
        await dbInstance.execAsync(`
          DROP TRIGGER IF EXISTS trg_sync_ins_${tabla};
          CREATE TRIGGER trg_sync_ins_${tabla} AFTER INSERT ON ${tabla}
          WHEN ${NO_APLICANDO}
          BEGIN
            UPDATE ${tabla} SET
              _ver = COALESCE(NEW._ver, 0) + 1,
              _dirty = 1,
              _mod = ${AHORA_SQL},
              _dev = ${DEVICE_SQL},
              _deleted = COALESCE(NEW._deleted, 0)
            WHERE ${clave} = NEW.${clave};
          END;

          DROP TRIGGER IF EXISTS trg_sync_upd_${tabla};
          CREATE TRIGGER trg_sync_upd_${tabla} AFTER UPDATE ON ${tabla}
          WHEN ${NO_APLICANDO} AND NEW._ver IS OLD._ver AND NEW._dirty IS OLD._dirty
          BEGIN
            UPDATE ${tabla} SET
              _ver = COALESCE(NEW._ver, 0) + 1,
              _dirty = 1,
              _mod = ${AHORA_SQL},
              _dev = ${DEVICE_SQL}
            WHERE ${clave} = NEW.${clave};
          END;
        `);
      }
    }
  } finally {
    await setMeta(dbInstance, 'aplicando', '0');
  }
};

// Ejecuta fn con los triggers apagados (lo que se escriba no cuenta como
// cambio local). Siempre los vuelve a encender, aunque fn falle.
export const sinMarcarCambios = async (dbInstance, fn) => {
  await setMeta(dbInstance, 'aplicando', '1');
  try {
    return await fn();
  } finally {
    await setMeta(dbInstance, 'aplicando', '0');
  }
};

// Deja todos los registros como "ya sincronizados" (sin cambios locales,
// base = su propia versión). Se usa en la copia que se sube y en la BD
// local justo después de una subida exitosa.
export const marcarTodoSincronizado = async (dbInstance) => {
  await sinMarcarCambios(dbInstance, async () => {
    for (const { tabla } of TABLAS_SYNC) {
      if (!(await tablaExiste(dbInstance, tabla))) continue;
      await dbInstance.execAsync(
        `UPDATE ${tabla} SET _dirty = 0, _base = CAST(_ver AS TEXT) || ':' || COALESCE(_dev, '')`
      );
    }
  });
};

export const contarCambiosLocales = async (dbInstance) => {
  let total = 0;
  for (const { tabla } of TABLAS_SYNC) {
    if (!(await tablaExiste(dbInstance, tabla))) continue;
    const row = await dbInstance.getFirstAsync(
      `SELECT COUNT(*) AS n FROM ${tabla} WHERE _dirty = 1`
    );
    total += row?.n || 0;
  }
  return total;
};
