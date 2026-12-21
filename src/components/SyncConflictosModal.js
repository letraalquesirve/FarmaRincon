// src/components/SyncConflictosModal.js
//
// Pantalla para resolver los choques de la sincronización: el mismo
// registro cambió en este celular y en otro. Se muestran las dos versiones
// (solo los datos que son distintos), con la más reciente ya marcada, y el
// usuario elige cuál se queda. Se compara el registro completo: se queda
// una versión entera, no una mezcla de campos.
import React, { useEffect, useMemo, useState } from 'react';
import { Modal, View, Text, TouchableOpacity, StyleSheet, ScrollView } from 'react-native';
import { AlertTriangle, Smartphone, Cloud, CheckCircle2 } from 'lucide-react-native';

const ETIQUETAS_CAMPO = {
  nombre: 'Nombre',
  presentacion: 'Presentación',
  categoria: 'Categoría',
  cantidad: 'Cantidad',
  vencimiento: 'Vencimiento (FV)',
  imagen: 'Foto',
  audio: 'Audio',
  fechaRegistro: 'Fecha de registro',
  activo: 'Estado',
  fechaBaja: 'Fecha de baja',
  userName: 'Registrado por',
  ubicacion: 'Ubicación',
  fechaEdicion: 'Fecha de edición',
  editadoPor: 'Editado por',
  fechaReactivacion: 'Fecha de reactivación',
  reactivadoPor: 'Reactivado por',
  nombreSolicitante: 'Solicitante',
  lugarResidencia: 'Lugar',
  telefonoContacto: 'Teléfono',
  notas: 'Notas',
  medicamentosSolicitados: 'Medicamentos pedidos',
  atendido: 'Atendido',
  entregasRealizadas: 'Entregas hechas',
  fechaPedido: 'Fecha del pedido',
  fechaAtencion: 'Fecha de atención',
  creadoPor: 'Creado por',
  atendidoPor: 'Atendido por',
  esAuto: 'Reparto automático',
  destino: 'Destino',
  fechaCreacion: 'Fecha de creación',
  estado: 'Estado',
  items: 'Medicamentos',
  pedidoId: 'Pedido',
  darSeguimiento: 'Dar seguimiento',
  esMultiple: 'Entrega múltiple',
  ultimaModificacion: 'Última modificación',
  tipo: 'Tipo',
  email: 'Email',
  movimiento: 'Movimiento',
  fecha: 'Fecha',
  user: 'Usuario',
  categoria_propia: 'Categoría propia',
  _deleted: 'Borrado',
};

const fechaHora = (iso) => {
  if (!iso) return 'fecha desconocida';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

const resumirLista = (texto) => {
  try {
    const lista = JSON.parse(texto || '[]');
    if (!Array.isArray(lista)) return String(texto);
    if (lista.length === 0) return '(vacío)';
    const nombres = lista.map((x) => {
      if (!x || typeof x !== 'object') return String(x);
      const nombre = x.nombre || x.medicamento || x.nombreMedicamento || '';
      const cant = x.cantidad ?? x.cantidadSolicitada ?? x.cantidadEntregada;
      return cant !== undefined && cant !== null ? `${nombre} (${cant})` : nombre || '…';
    });
    const corto = nombres.slice(0, 6).join(', ');
    return nombres.length > 6 ? `${corto} y ${nombres.length - 6} más` : corto;
  } catch (e) {
    return String(texto).slice(0, 160);
  }
};

const mostrarValor = (campo, valor) => {
  if (campo === '_deleted') return Number(valor) === 1 ? '🗑️ BORRADO' : 'Existe';
  if (campo === 'imagen' || campo === 'audio') return valor ? 'Tiene (distinta)' : 'No tiene';
  if (campo === 'activo') return Number(valor) === 1 ? 'Activo' : 'Inactivo';
  if (['atendido', 'esAuto', 'darSeguimiento', 'esMultiple'].includes(campo))
    return Number(valor) === 1 ? 'Sí' : 'No';
  if (['medicamentosSolicitados', 'entregasRealizadas', 'items'].includes(campo)) {
    return resumirLista(valor);
  }
  if (valor === null || valor === undefined || valor === '') return '(vacío)';
  const texto = String(valor);
  return texto.length > 160 ? `${texto.slice(0, 160)}…` : texto;
};

const tituloDe = (c) => {
  const f = c.local || c.remoto || {};
  switch (c.tabla) {
    case 'medicamentos':
      return [f.nombre, f.presentacion, f.vencimiento ? `FV ${f.vencimiento}` : null]
        .filter(Boolean)
        .join(' · ');
    case 'pedidos':
      return `Pedido de ${f.nombreSolicitante || '¿?'}`;
    case 'entregas':
      return `Entrega a ${f.destino || '¿?'}`;
    case 'history':
      return `${f.movimiento || 'Movimiento'}: ${f.nombre || ''}`;
    case 'categoria_equivalencias':
      return f.categoria_mexico || '';
    default:
      return f.nombre || c.k;
  }
};

export default function SyncConflictosModal({ visible, conflictos, onTerminar }) {
  const lista = conflictos || [];
  const [indice, setIndice] = useState(0);
  const [decisiones, setDecisiones] = useState({});

  useEffect(() => {
    if (visible) {
      setIndice(0);
      setDecisiones(Object.fromEntries(lista.map((c) => [c.id, c.sugerido])));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, conflictos]);

  const actual = lista[indice];
  const esUltimo = indice >= lista.length - 1;

  const campos = useMemo(() => {
    if (!actual) return [];
    return actual.campos.filter((c) => ETIQUETAS_CAMPO[c] !== undefined || !c.startsWith('_'));
  }, [actual]);

  if (!actual) return null;

  const elegido = decisiones[actual.id] || actual.sugerido;
  const elegir = (lado) => setDecisiones((d) => ({ ...d, [actual.id]: lado }));

  const tarjeta = (lado) => {
    const fila = lado === 'local' ? actual.local : actual.remoto;
    const seleccionada = elegido === lado;
    const esReciente = actual.sugerido === lado;
    const Icono = lado === 'local' ? Smartphone : Cloud;
    return (
      <TouchableOpacity
        key={lado}
        style={[styles.tarjeta, seleccionada && styles.tarjetaElegida]}
        onPress={() => elegir(lado)}
        activeOpacity={0.8}
      >
        <View style={styles.tarjetaHeader}>
          <Icono color={seleccionada ? '#4F46E5' : '#6B7280'} size={18} />
          <Text style={[styles.tarjetaTitulo, seleccionada && styles.textoElegido]}>
            {lado === 'local' ? 'Este celular' : 'Servidor (otro celular)'}
          </Text>
          {seleccionada && <CheckCircle2 color="#4F46E5" size={18} />}
        </View>
        <Text style={styles.tarjetaFecha}>
          Cambiado el {fechaHora(fila._mod)}
          {esReciente ? '  ·  más reciente' : ''}
        </Text>
        {campos.map((campo) => (
          <View key={campo} style={styles.campoFila}>
            <Text style={styles.campoNombre}>{ETIQUETAS_CAMPO[campo] || campo}</Text>
            <Text style={styles.campoValor}>{mostrarValor(campo, fila[campo])}</Text>
          </View>
        ))}
      </TouchableOpacity>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent>
      <View style={styles.overlay}>
        <View style={styles.contenido}>
          <View style={styles.header}>
            <AlertTriangle color="#D97706" size={22} />
            <Text style={styles.titulo}>Cambios en los dos lados</Text>
            <Text style={styles.contador}>
              {indice + 1} de {lista.length}
            </Text>
          </View>
          <Text style={styles.explicacion}>
            Este registro se cambió aquí y en otro celular. Elige cuál versión se queda (se queda
            completa). La más reciente ya está marcada.
          </Text>
          <Text style={styles.registro}>
            {actual.etiqueta}: {tituloDe(actual)}
          </Text>

          <ScrollView style={styles.scroll} contentContainerStyle={{ gap: 10 }}>
            {tarjeta('local')}
            {tarjeta('remoto')}
          </ScrollView>

          {lista.length > 1 && (
            <TouchableOpacity
              style={styles.botonTexto}
              onPress={() => {
                const todas = Object.fromEntries(lista.map((c) => [c.id, c.sugerido]));
                onTerminar(todas);
              }}
            >
              <Text style={styles.botonTextoLabel}>
                Usar la más reciente en los {lista.length} y terminar
              </Text>
            </TouchableOpacity>
          )}

          <View style={styles.botones}>
            <TouchableOpacity
              style={[styles.boton, styles.botonCancelar]}
              onPress={() => onTerminar(null)}
            >
              <Text style={styles.botonCancelarLabel}>Cancelar</Text>
            </TouchableOpacity>
            {indice > 0 && (
              <TouchableOpacity
                style={[styles.boton, styles.botonSecundario]}
                onPress={() => setIndice((i) => i - 1)}
              >
                <Text style={styles.botonSecundarioLabel}>Anterior</Text>
              </TouchableOpacity>
            )}
            <TouchableOpacity
              style={[styles.boton, styles.botonPrimario]}
              onPress={() => (esUltimo ? onTerminar(decisiones) : setIndice((i) => i + 1))}
            >
              <Text style={styles.botonPrimarioLabel}>{esUltimo ? 'Aplicar' : 'Siguiente'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    padding: 16,
  },
  contenido: {
    backgroundColor: 'white',
    borderRadius: 16,
    padding: 16,
    maxHeight: '92%',
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 },
  titulo: { fontSize: 18, fontWeight: 'bold', color: '#111827', flex: 1 },
  contador: { fontSize: 13, color: '#6B7280' },
  explicacion: { fontSize: 13, color: '#4B5563', marginBottom: 8 },
  registro: { fontSize: 15, fontWeight: '600', color: '#1F2937', marginBottom: 10 },
  scroll: { flexGrow: 0 },
  tarjeta: {
    borderWidth: 2,
    borderColor: '#E5E7EB',
    borderRadius: 12,
    padding: 12,
    backgroundColor: '#F9FAFB',
  },
  tarjetaElegida: { borderColor: '#4F46E5', backgroundColor: '#EEF2FF' },
  tarjetaHeader: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  tarjetaTitulo: { fontSize: 15, fontWeight: '600', color: '#374151', flex: 1 },
  textoElegido: { color: '#4F46E5' },
  tarjetaFecha: { fontSize: 12, color: '#6B7280', marginTop: 2, marginBottom: 6 },
  campoFila: { marginTop: 4 },
  campoNombre: { fontSize: 12, color: '#6B7280' },
  campoValor: { fontSize: 14, color: '#111827' },
  botonTexto: { paddingVertical: 10, alignItems: 'center' },
  botonTextoLabel: { color: '#4F46E5', fontWeight: '600', fontSize: 13 },
  botones: { flexDirection: 'row', gap: 8, marginTop: 6 },
  boton: { flex: 1, paddingVertical: 12, borderRadius: 10, alignItems: 'center' },
  botonCancelar: { backgroundColor: '#F3F4F6' },
  botonCancelarLabel: { color: '#374151', fontWeight: '600' },
  botonSecundario: { backgroundColor: '#E0E7FF' },
  botonSecundarioLabel: { color: '#4F46E5', fontWeight: '600' },
  botonPrimario: { backgroundColor: '#4F46E5' },
  botonPrimarioLabel: { color: 'white', fontWeight: '600' },
});
