// src/components/inventory/EntregaMultipleModal.js
// Entrega múltiple: reparte un medicamento (registro = medicamento + FV) entre
// las entregas abiertas marcadas como "Entrega múltiple", con una cantidad
// DISTINTA para cada una. Se bloquea si el total supera el stock.
import React, { useState, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  Modal,
  TouchableOpacity,
  TextInput,
  ScrollView,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Keyboard,
} from 'react-native';
import { X, Truck } from 'lucide-react-native';
import {
  entregasList,
  entregaUpdate,
  medicamentoGetOne,
  medicamentoUpdate,
  historyCreate,
} from '../../services/LocalDataService';
import { formatFV } from '../../utils/dateUtils';

// Abierta y marcada para llenarse con entrega múltiple
const esMultipleAbierta = (e) => e.estado === 'abierta' && !!e.esMultiple;

export const EntregaMultipleModal = ({ visible, medicamento, userName, onClose, onDone }) => {
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [abiertas, setAbiertas] = useState([]);
  const [stock, setStock] = useState(0);
  const [cantidades, setCantidades] = useState({}); // entregaId -> texto
  const [alturaTeclado, setAlturaTeclado] = useState(0);

  useEffect(() => {
    const mostrar = Keyboard.addListener('keyboardDidShow', (e) =>
      setAlturaTeclado(e.endCoordinates.height)
    );
    const ocultar = Keyboard.addListener('keyboardDidHide', () => setAlturaTeclado(0));
    return () => {
      mostrar.remove();
      ocultar.remove();
    };
  }, []);

  const cargar = useCallback(async () => {
    if (!medicamento?.id) return;
    setCargando(true);
    try {
      const [todas, fresco] = await Promise.all([entregasList(), medicamentoGetOne(medicamento.id)]);
      setAbiertas(
        todas
          .filter(esMultipleAbierta)
          .sort((a, b) => new Date(a.fechaCreacion || 0) - new Date(b.fechaCreacion || 0))
      );
      setStock(Number(fresco?.cantidad) || 0);
    } catch (error) {
      console.error('Error cargando entregas abiertas:', error);
      Alert.alert('Error', 'No se pudieron cargar las entregas abiertas');
    } finally {
      setCargando(false);
    }
  }, [medicamento?.id]);

  useEffect(() => {
    if (visible) {
      setCantidades({});
      cargar();
    }
  }, [visible, cargar]);

  const cantidadDe = (id) => {
    const v = parseInt(cantidades[id], 10);
    return !isNaN(v) && v > 0 ? v : 0;
  };
  const asignaciones = abiertas.map((e) => ({ entrega: e, cantidad: cantidadDe(e.id) })).filter((a) => a.cantidad > 0);
  const n = abiertas.length;
  const total = asignaciones.reduce((acc, a) => acc + a.cantidad, 0);
  const noAlcanza = total > stock;
  const puedeConfirmar = total > 0 && !noAlcanza && !guardando;

  const confirmar = () => {
    if (!puedeConfirmar) return;
    Alert.alert(
      'Confirmar entrega múltiple',
      `Se repartirán ${total} uds de "${medicamento?.nombre}" entre ${asignaciones.length} ${asignaciones.length === 1 ? 'entrega' : 'entregas'} y se descontarán del stock. ¿Continuar?`,
      [
        { text: 'Cancelar', style: 'cancel' },
        { text: 'Entregar', onPress: aplicar },
      ]
    );
  };

  const aplicar = async () => {
    setGuardando(true);
    try {
      // Datos frescos justo antes de aplicar (el stock o las entregas pudieron cambiar).
      const [todas, fresco] = await Promise.all([entregasList(), medicamentoGetOne(medicamento.id)]);
      const vigentes = todas.filter(esMultipleAbierta);
      let disponible = Number(fresco?.cantidad) || 0;
      // Cada entrega elegida debe seguir abierta y marcada
      const lista = asignaciones.map((a) => ({
        entrega: vigentes.find((e) => e.id === a.entrega.id),
        cantidad: a.cantidad,
      }));
      if (lista.some((l) => !l.entrega)) {
        throw new Error('Alguna entrega ya no está abierta. Revisa la lista.');
      }
      const totalAplicar = lista.reduce((acc, l) => acc + l.cantidad, 0);
      if (totalAplicar > disponible) {
        throw new Error(`Stock insuficiente: se necesitan ${totalAplicar} y hay ${disponible} disponibles.`);
      }

      const ahora = new Date().toISOString();
      for (const { entrega, cantidad: x } of lista) {
        const items = [...(entrega.items || [])];
        // El mismo registro (medicamento + FV) se suma; si no estaba, se agrega.
        const idx = items.findIndex((it) => it.medicamentoId === fresco.id);
        if (idx >= 0) {
          items[idx] = { ...items[idx], cantidad: (Number(items[idx].cantidad) || 0) + x, fechaAgregado: ahora };
        } else {
          items.push({
            medicamentoId: fresco.id,
            nombre: fresco.nombre,
            presentacion: fresco.presentacion || 'No especificada',
            cantidad: x,
            ubicacion: fresco.ubicacion || '',
            vencimiento: fresco.vencimiento,
            fechaAgregado: ahora,
          });
        }
        // Paso a paso: entrega, luego stock, luego historial. Si algo falla a
        // mitad, lo ya aplicado queda consistente.
        await entregaUpdate(entrega.id, { items, ultimaModificacion: ahora });
        disponible -= x;
        await medicamentoUpdate(fresco.id, { cantidad: disponible, editadoPor: userName });
        await historyCreate({
          id_med: fresco.id,
          fecha: ahora,
          user: userName,
          movimiento: 'Entregando',
          cantidad: x,
          nombre: fresco.nombre,
        });
      }

      Alert.alert(
        'Éxito',
        `Se repartieron ${totalAplicar} unidades entre ${lista.length} ${lista.length === 1 ? 'entrega' : 'entregas'}. Quedan ${disponible}.`
      );
      onDone && onDone();
    } catch (error) {
      console.error('Error en entrega múltiple:', error);
      Alert.alert('No se pudo completar', error.message || 'Error desconocido');
      cargar();
    } finally {
      setGuardando(false);
    }
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={[styles.sheet, { marginBottom: alturaTeclado }]}>
          <View style={styles.header}>
            <Truck color="white" size={18} />
            <Text style={styles.headerTitle}>Entrega múltiple</Text>
            <TouchableOpacity onPress={onClose} disabled={guardando}>
              <X color="white" size={22} />
            </TouchableOpacity>
          </View>

          <ScrollView style={styles.body} keyboardShouldPersistTaps="handled">
            <Text style={styles.medNombre}>{medicamento?.nombre}</Text>
            <Text style={styles.medDetalle}>
              {medicamento?.presentacion || 'Sin presentación'} · FV:{' '}
              {formatFV(medicamento?.vencimiento) || 'sin FV'}
            </Text>
            <Text style={styles.stock}>Stock disponible: {stock} uds</Text>

            {cargando ? (
              <ActivityIndicator color="#7C3AED" style={{ marginVertical: 20 }} />
            ) : n === 0 ? (
              <Text style={styles.vacio}>
                No hay entregas abiertas marcadas como "Entrega múltiple". Crea una con ese check, o
                márcala desde su ficha en Entregas.
              </Text>
            ) : (
              <>
                <Text style={styles.label}>Cantidad para cada entrega (deja vacía la que no recibe)</Text>
                {abiertas.map((e) => (
                  <View key={e.id} style={styles.fila}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.filaDestino} numberOfLines={1}>
                        {e.destino}
                      </Text>
                      <Text style={styles.filaMeta}>{(e.items || []).length} med.</Text>
                    </View>
                    <TextInput
                      style={styles.inputFila}
                      value={cantidades[e.id] || ''}
                      onChangeText={(t) => setCantidades((prev) => ({ ...prev, [e.id]: t.replace(/[^0-9]/g, '') }))}
                      keyboardType="numeric"
                      placeholder="0"
                      placeholderTextColor="#9CA3AF"
                    />
                  </View>
                ))}
              </>
            )}

            {total > 0 && (
              <View style={[styles.resumen, noAlcanza && styles.resumenError]}>
                <Text style={[styles.resumenTexto, noAlcanza && { color: '#B91C1C' }]}>
                  {asignaciones.length} {asignaciones.length === 1 ? 'entrega' : 'entregas'} = {total} uds ·
                  Disponible: {stock}
                </Text>
                {noAlcanza && (
                  <Text style={styles.resumenAviso}>
                    Stock insuficiente: te pasas por {total - stock}. Baja alguna cantidad.
                  </Text>
                )}
              </View>
            )}
          </ScrollView>

          <TouchableOpacity
            style={[styles.confirmar, !puedeConfirmar && styles.confirmarDeshabilitado]}
            disabled={!puedeConfirmar}
            onPress={confirmar}
          >
            {guardando ? (
              <ActivityIndicator color="white" />
            ) : (
              <Text style={styles.confirmarTexto}>Repartir</Text>
            )}
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: 'white',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    maxHeight: '88%',
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#7C3AED',
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  headerTitle: { flex: 1, color: 'white', fontSize: 16, fontWeight: 'bold' },
  body: { paddingHorizontal: 16, paddingTop: 12 },
  medNombre: { fontSize: 15, fontWeight: 'bold', color: '#1F2937' },
  medDetalle: { fontSize: 12, color: '#4B5563', marginTop: 2 },
  stock: { fontSize: 12, fontWeight: '700', color: '#7C3AED', marginTop: 4, marginBottom: 8 },
  label: { fontSize: 12, fontWeight: '700', color: '#374151', marginTop: 10, marginBottom: 4 },
  input: {
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontSize: 16,
    color: '#111827',
  },
  vacio: { fontSize: 13, color: '#6B7280', marginVertical: 16, textAlign: 'center' },
  fila: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  filaDestino: { fontSize: 13, color: '#1F2937' },
  inputFila: {
    width: 80,
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    fontSize: 15,
    textAlign: 'center',
    color: '#111827',
  },
  filaMeta: { fontSize: 11, color: '#6B7280' },
  resumen: {
    backgroundColor: '#EDE9FE',
    borderRadius: 8,
    padding: 10,
    marginTop: 12,
    marginBottom: 12,
  },
  resumenError: { backgroundColor: '#FEE2E2' },
  resumenTexto: { fontSize: 13, fontWeight: '700', color: '#5B21B6' },
  resumenAviso: { fontSize: 12, color: '#B91C1C', marginTop: 4 },
  confirmar: {
    backgroundColor: '#7C3AED',
    margin: 12,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  confirmarDeshabilitado: { backgroundColor: '#C4B5FD' },
  confirmarTexto: { color: 'white', fontWeight: 'bold', fontSize: 14 },
});
