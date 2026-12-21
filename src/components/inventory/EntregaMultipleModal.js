// src/components/inventory/EntregaMultipleModal.js
// Entrega múltiple: reparte la MISMA cantidad X de un medicamento (registro =
// medicamento + FV) a TODAS las entregas abiertas (las que no están ligadas a
// un pedido). Se bloquea si el stock no alcanza para todas.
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

export const EntregaMultipleModal = ({ visible, medicamento, userName, onClose, onDone }) => {
  const [cargando, setCargando] = useState(false);
  const [guardando, setGuardando] = useState(false);
  const [abiertas, setAbiertas] = useState([]);
  const [stock, setStock] = useState(0);
  const [cantidadTexto, setCantidadTexto] = useState('');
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
          .filter((e) => e.estado === 'abierta' && !e.pedidoId)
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
      setCantidadTexto('');
      cargar();
    }
  }, [visible, cargar]);

  const x = parseInt(cantidadTexto, 10);
  const xValida = !isNaN(x) && x > 0;
  const n = abiertas.length;
  const total = xValida ? x * n : 0;
  const noAlcanza = xValida && total > stock;
  const puedeConfirmar = xValida && n > 0 && !noAlcanza && !guardando;

  const confirmar = () => {
    if (!puedeConfirmar) return;
    Alert.alert(
      'Confirmar entrega múltiple',
      `Se agregarán ${x} uds de "${medicamento?.nombre}" a cada una de las ${n} entregas abiertas (${total} en total) y se descontarán del stock. ¿Continuar?`,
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
      const lista = todas.filter((e) => e.estado === 'abierta' && !e.pedidoId);
      let disponible = Number(fresco?.cantidad) || 0;
      if (lista.length === 0) throw new Error('Ya no hay entregas abiertas');
      if (x * lista.length > disponible) {
        throw new Error(
          `Stock insuficiente: se necesitan ${x * lista.length} y hay ${disponible} disponibles.`
        );
      }

      const ahora = new Date().toISOString();
      for (const entrega of lista) {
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
        `Se entregaron ${x} unidades a cada una de las ${lista.length} entregas abiertas (${x * lista.length} en total). Quedan ${disponible}.`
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

            <Text style={styles.label}>Cantidad para CADA entrega abierta</Text>
            <TextInput
              style={styles.input}
              value={cantidadTexto}
              onChangeText={setCantidadTexto}
              keyboardType="numeric"
              placeholder="Ej: 10"
              placeholderTextColor="#9CA3AF"
            />

            {cargando ? (
              <ActivityIndicator color="#7C3AED" style={{ marginVertical: 20 }} />
            ) : n === 0 ? (
              <Text style={styles.vacio}>No hay entregas abiertas pendientes.</Text>
            ) : (
              <>
                <Text style={styles.label}>Entregas abiertas ({n})</Text>
                {abiertas.map((e) => (
                  <View key={e.id} style={styles.fila}>
                    <Text style={styles.filaDestino} numberOfLines={1}>
                      {e.destino}
                    </Text>
                    <Text style={styles.filaMeta}>
                      {(e.items || []).length} med. · {formatFV(e.fechaCreacion) || ''}
                    </Text>
                  </View>
                ))}
              </>
            )}

            {xValida && n > 0 && (
              <View style={[styles.resumen, noAlcanza && styles.resumenError]}>
                <Text style={[styles.resumenTexto, noAlcanza && { color: '#B91C1C' }]}>
                  {x} × {n} {n === 1 ? 'entrega' : 'entregas'} = {total} uds
                </Text>
                {noAlcanza && (
                  <Text style={styles.resumenAviso}>
                    Stock insuficiente: necesitas {total} y hay {stock}. Baja la cantidad (máximo{' '}
                    {Math.floor(stock / n)} por entrega).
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
              <Text style={styles.confirmarTexto}>Entregar a todas las abiertas</Text>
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
    justifyContent: 'space-between',
    paddingVertical: 6,
    borderBottomWidth: 1,
    borderBottomColor: '#F3F4F6',
  },
  filaDestino: { flex: 1, fontSize: 13, color: '#1F2937' },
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
