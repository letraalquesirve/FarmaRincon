// src/screens/RegisterScreen.js
import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Alert,
  Image,
  ActivityIndicator,
  Platform,
  Modal,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { Audio } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File, Directory, Paths } from 'expo-file-system';
import {
  Camera as CameraIcon,
  Image as ImageIcon,
  X,
  Check,
  AlertCircle,
  Package,
  Plus,
  Sparkles,
  Mic,
  Upload,
  Play,
  StopCircle,
} from 'lucide-react-native';
import DatePickerInput from '../components/DatePickerInput';
import KeyboardAvoidingScrollView from '../components/KeyboardAvoidingScrollView';
import { getDaysUntilExpiry } from '../utils/dateUtils';
import CategoriaPicker from '../components/CategoriaPicker';
import UbicacionPicker from '../components/UbicacionPicker';
import {
  medicamentosList,
  medicamentoCreate,
  medicamentoUpdate,
  medicamentoGetOne,
  historyCreate,
  categoriaGetByNombre,
  catalogoMexicoBuscar,
  traducirCategoriaMexico,
  catalogoMexicoCategoriasDisponibles,
} from '../services/LocalDataService';
import {
  buscarCategoriaPorNombreParecido,
  buscarCategoriaEnInventario,
  buscarCoincidenciasNombre,
} from '../utils/categoriaSimilar';

export default function RegisterScreen({ user }) {
  // ==================== ESTADOS PRINCIPALES ====================
  const [step, setStep] = useState('capture');
  const [imageUri, setImageUri] = useState(null);
  const [imageBase64, setImageBase64] = useState(null);
  const [comprimiendo, setComprimiendo] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [mensajeReintentoIA, setMensajeReintentoIA] = useState('');
  const [checkingDuplicate, setCheckingDuplicate] = useState(false);
  const [duplicateFound, setDuplicateFound] = useState(null);
  // Avisos "ya existe algo parecido" mientras se escribe el nombre (formulario
  // de foto y manual), para no duplicar sin querer.
  const [coincidenciasFoto, setCoincidenciasFoto] = useState([]);
  const [coincidenciasManual, setCoincidenciasManual] = useState([]);
  // Medicamento ya existente elegido por el usuario para sumarle la cantidad
  // nueva (reabastecimiento) en vez de crear un registro nuevo.
  const [fusionFoto, setFusionFoto] = useState(null);
  const [fusionManual, setFusionManual] = useState(null);
  // Modo "este medicamento no tiene FV": muestra los parecidos que tampoco tienen FV.
  const [sinFvFoto, setSinFvFoto] = useState(false);
  const [sinFvManual, setSinFvManual] = useState(false);
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [consultandoCategoria, setConsultandoCategoria] = useState(false);
  const [formData, setFormData] = useState({
    nombre: '',
    presentacion: '',
    categoria: '',
    cantidad: '',
    vencimiento: '',
    ubicacion: '',
  });
  const [manualModalVisible, setManualModalVisible] = useState(false);
  const [manualFormData, setManualFormData] = useState({
    nombre: '',
    presentacion: '',
    categoria: '',
    cantidad: '',
    vencimiento: '',
    ubicacion: '',
  });
  const [manualImageUri, setManualImageUri] = useState(null);
  const [manualImageBase64, setManualImageBase64] = useState(null);
  const [ultimoMedicamento, setUltimoMedicamento] = useState(null);
  const [permission, requestPermission] = useCameraPermissions();
  const cameraRef = useRef(null);

  // ==================== ESTADOS PARA AUDIO (solo expo-av) ====================
  const [audioUri, setAudioUri] = useState(null);
  const [audioBase64, setAudioBase64] = useState(null);
  const [isRecording, setIsRecording] = useState(false);
  const [recording, setRecording] = useState(null);
  const [sound, setSound] = useState(null);
  const [processingAudio, setProcessingAudio] = useState(false);
  const [audioFileInfo, setAudioFileInfo] = useState(null);

  // Refs
  const imageBase64Ref = useRef(null);
  const manualImageBase64Ref = useRef(null);

  // ==================== EFECTOS ====================
  useEffect(() => {
    const checkApiKey = async () => {
      try {
        const key = await AsyncStorage.getItem('gemini_api_key');
        if (key) {
          console.log('✅ API Key encontrada');
        } else {
          console.log('❌ API Key NO encontrada');
          Alert.alert(
            'Configuración requerida',
            'Debes configurar tu API Key de Gemini en la pantalla de inicio'
          );
        }
      } catch (error) {
        console.error('Error checking API Key:', error);
      }
    };
    checkApiKey();
  }, []);

  useEffect(() => {
    cargarUltimoMedicamento();
  }, []);

  // Limpiar grabación al cerrar el modal
  useEffect(() => {
    if (!manualModalVisible && recording) {
      const cleanup = async () => {
        try {
          if (recording) {
            await recording.stopAndUnloadAsync();
            setRecording(null);
          }
          setIsRecording(false);
          setAudioUri(null);
          setAudioBase64(null);
        } catch (e) {
          console.log('Error limpiando grabación:', e);
        }
      };
      cleanup();
    }
  }, [manualModalVisible]);

  // ==================== FUNCIONES DE UTILIDAD ====================
  const getUserName = () => user?.nombre || 'usuario';

  const obtenerUbicacionDesdeCategoria = async (categoriaNombre) => {
    if (!categoriaNombre || categoriaNombre.trim() === '') return '';
    try {
      const categoria = await categoriaGetByNombre(categoriaNombre);
      return categoria?.ubicacion || '';
    } catch (error) {
      console.error('Error obteniendo ubicación de categoría:', error);
      return '';
    }
  };

  const registrarHistory = async (idMed, fecha, user, movimiento, cantidad, nombreMed = '') => {
    try {
      await historyCreate({
        id_med: idMed,
        fecha: fecha,
        user: user,
        movimiento: movimiento,
        cantidad: cantidad,
        nombre: nombreMed,
      });
      console.log(`📝 History registrado: ${movimiento}`);
    } catch (error) {
      console.error('Error registrando history:', error);
    }
  };

  const getStatusColor = (fecha) => {
    const days = getDaysUntilExpiry(fecha);
    if (days < 0) return 'vencido';
    if (days <= 30) return 'porVencer';
    return 'vigente';
  };

  const getStatusText = (fecha) => {
    const days = getDaysUntilExpiry(fecha);
    if (days < 0) return 'VENCIDO';
    if (days <= 30) return `Vence en ${days} días`;
    return 'Vigente';
  };

  const cargarUltimoMedicamento = async () => {
    try {
      const items = await medicamentosList();
      if (items.length === 0) {
        setUltimoMedicamento(null);
        return;
      }
      const ultimo = [...items].sort(
        (a, b) => new Date(b.fechaRegistro || 0) - new Date(a.fechaRegistro || 0)
      )[0];
      setUltimoMedicamento(ultimo);
    } catch (error) {
      console.error('Error cargando último medicamento:', error);
    }
  };

  const comprimirImagenParaStorage = async (uri) => {
    if (!uri) return null;
    setComprimiendo(true);
    try {
      let resultado = await ImageManipulator.manipulateAsync(uri, [{ resize: { width: 600 } }], {
        compress: 0.3,
        base64: true,
        format: ImageManipulator.SaveFormat.JPEG,
      });
      return resultado.base64;
    } catch (error) {
      console.error('Error comprimiendo imagen:', error);
      return null;
    } finally {
      setComprimiendo(false);
    }
  };

  // ==================== FUNCIONES DE AUDIO (solo expo-av) ====================
  const setupAudio = async () => {
    const { status } = await Audio.requestPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert('Permiso denegado', 'Se necesita acceso al micrófono para grabar audio');
      return false;
    }
    await Audio.setAudioModeAsync({
      allowsRecordingIOS: true,
      playsInSilentModeIOS: true,
      staysActiveInBackground: false,
      shouldDuckAndroid: true,
      playThroughEarpieceAndroid: false,
    });
    return true;
  };

  // Elimina la importación antigua
  // import * as FileSystem from 'expo-file-system';

  // Usa la nueva API con importación nombrada

  // ==================== FUNCIONES DE AUDIO CORREGIDAS ====================

  const uriToBase64 = async (uri) => {
    try {
      const file = new File(uri);

      // Esperar a que el archivo exista
      let exists = false;
      let attempts = 0;
      while (!exists && attempts < 30) {
        exists = file.exists;
        if (!exists) {
          await new Promise((r) => setTimeout(r, 100));
          attempts++;
        }
      }

      if (!exists) {
        throw new Error('El archivo no existe');
      }

      return file.base64Sync();
    } catch (error) {
      console.error('Error en uriToBase64:', error);
      throw error;
    }
  };

  const startRecording = async () => {
    if (isRecording || recording) return;

    const hasPermissions = await setupAudio();
    if (!hasPermissions) return;

    try {
      const { recording: newRecording } = await Audio.Recording.createAsync(
        Audio.RecordingOptionsPresets.HIGH_QUALITY
      );
      setRecording(newRecording);
      setIsRecording(true);
      console.log('🎙️ Grabación iniciada');
    } catch (err) {
      console.error('Error al grabar:', err);
      Alert.alert('Error', 'No se pudo iniciar la grabación: ' + err.message);
    }
  };

  const stopRecording = async () => {
    if (!recording) return;

    try {
      setIsRecording(false);
      await recording.stopAndUnloadAsync();
      const uri = recording.getURI();
      console.log('URI obtenida:', uri);
      setAudioUri(uri);

      // Convertir a base64 usando la nueva API
      const base64 = await uriToBase64(uri);
      if (base64) {
        setAudioBase64(base64);
        setAudioFileInfo({
          uri: uri,
          name: `recording_${Date.now()}.m4a`,
          type: 'audio/m4a',
        });
        console.log('✅ Grabación detenida, tamaño base64:', base64.length);

        // Reproducir automáticamente (usando Audio de expo-av)
        try {
          const { sound: newSound } = await Audio.Sound.createAsync({ uri });
          setSound(newSound);
          await newSound.playAsync();
        } catch (playError) {
          console.log('No se pudo reproducir automáticamente:', playError);
        }
      } else {
        throw new Error('No se pudo convertir el audio a base64');
      }
    } catch (err) {
      console.error('Error al detener grabación:', err);
      Alert.alert('Error', 'No se pudo procesar el audio: ' + err.message);
    } finally {
      setRecording(null);
    }
  };

  const pickAudioFile = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'audio/*',
        copyToCacheDirectory: true,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      setAudioUri(asset.uri);
      setAudioFileInfo({
        uri: asset.uri,
        name: asset.name,
        type: asset.mimeType,
      });

      const base64 = await uriToBase64(asset.uri);
      if (base64) {
        setAudioBase64(base64);
        const { sound: newSound } = await Audio.Sound.createAsync({ uri: asset.uri });
        setSound(newSound);
        await newSound.playAsync();
      } else {
        Alert.alert('Error', 'No se pudo leer el archivo de audio');
      }
    } catch (err) {
      console.error('Error seleccionando audio:', err);
      Alert.alert('Error', 'No se pudo seleccionar el archivo');
    }
  };

  const playAudio = async () => {
    if (!audioUri) {
      Alert.alert('Sin audio', 'No hay audio grabado o seleccionado');
      return;
    }
    try {
      if (sound) {
        await sound.replayAsync();
      } else {
        const { sound: newSound } = await Audio.Sound.createAsync({ uri: audioUri });
        setSound(newSound);
        await newSound.playAsync();
      }
    } catch (err) {
      console.error('Error reproduciendo audio:', err);
      Alert.alert('Error', 'No se pudo reproducir el audio');
    }
  };

  const processAudioWithAI = async () => {
    if (!audioBase64) {
      Alert.alert('Sin audio', 'Primero graba o selecciona un audio');
      return;
    }
    setProcessingAudio(true);
    try {
      const apiKey = await AsyncStorage.getItem('gemini_api_key');
      if (!apiKey) {
        Alert.alert('Error', 'Configura tu API Key de Gemini primero');
        setProcessingAudio(false);
        return;
      }

      const prompt = `Escucha atentamente la descripción del medicamento en el audio y extrae la siguiente información en formato JSON.
Debes responder ÚNICAMENTE con el JSON, sin texto adicional, sin explicaciones, sin markdown.

El JSON debe tener esta estructura exacta:
{
  "nombre": "nombre del medicamento",
  "presentacion": "presentación (ej: tabletas 500mg, jeringa, solución, etc.)",
  "categoria": "categoría farmacológica (ej: Analgésico, Antibiótico, Antiinflamatorio, Antihipertensivo, etc.)",
  "cantidad": "número de unidades o cantidad (ej: 300 tabletas, 10 ml, 30 cápsulas)",
  "vencimiento": "fecha de vencimiento en formato YYYY-MM-DD (si se menciona, si no, cadena vacía)"
}
Si no dictan día, asume el día 01 de ese mes.
La categoría no será dictada. Debes buscarla tú en la web dado el medicamento detectado.
Si no entiendes algún campo, déjalo como cadena vacía.`;

      console.log('📤 Enviando solicitud a Gemini...');

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [
              {
                parts: [
                  { text: prompt },
                  { inline_data: { mime_type: 'audio/mp3', data: audioBase64 } },
                ],
              },
            ],
            generationConfig: { temperature: 0.2, response_mime_type: 'application/json' },
          }),
        }
      );

      console.log('📥 Status code:', response.status);

      if (!response.ok) {
        const textResponse = await response.text();
        console.error('❌ Error response body:', textResponse);
        throw new Error(`HTTP ${response.status}: ${textResponse.substring(0, 200)}`);
      }

      const data = await response.json();
      console.log('✅ Respuesta recibida:', JSON.stringify(data, null, 2));

      let jsonText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
      console.log('📝 Texto extraído:', jsonText);

      // Limpiar marcadores de código
      jsonText = jsonText
        .replace(/```json\n?/g, '')
        .replace(/```\n?/g, '')
        .trim();

      const parsed = JSON.parse(jsonText);

      setManualFormData((prev) => ({
        ...prev,
        nombre: parsed.nombre || '',
        presentacion: parsed.presentacion || '',
        categoria: parsed.categoria || '',
        cantidad: parsed.cantidad ? parsed.cantidad.toString() : '',
        vencimiento: parsed.vencimiento || '',
      }));

      Alert.alert('Éxito', 'Audio procesado correctamente. Los campos se han rellenado.');
    } catch (error) {
      console.error('❌ Error en procesamiento de audio:', error);
      Alert.alert('Error', 'REVISE EL VPN. No se pudo procesar el audio: ' + error.message);
    } finally {
      setProcessingAudio(false);
    }
  };

  // ==================== FUNCIONES DE CÁMARA E IMAGEN ====================
  const takePicture = async () => {
    if (!cameraRef.current) return;
    try {
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.8, base64: true });
      if (!photo.uri) {
        Alert.alert('Error', 'No se pudo obtener la imagen');
        return;
      }
      setImageUri(photo.uri);
      setStep('processing');
      const base64Comprimido = await comprimirImagenParaStorage(photo.uri);
      imageBase64Ref.current = base64Comprimido;
      setImageBase64(base64Comprimido);
      await processImageWithAI(photo.base64);
    } catch (error) {
      console.error('Error tomando foto:', error);
      Alert.alert('Error', 'No se pudo tomar la foto');
      setStep('capture');
    }
  };

  const pickImage = async () => {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      quality: 0.8,
      base64: true,
    });
    if (!result.canceled && result.assets[0].uri) {
      setImageUri(result.assets[0].uri);
      setStep('processing');
      const base64Comprimido = await comprimirImagenParaStorage(result.assets[0].uri);
      imageBase64Ref.current = base64Comprimido;
      setImageBase64(base64Comprimido);
      await processImageWithAI(result.assets[0].base64);
    }
  };

  const tomarFotoManual = async (tipo) => {
    try {
      let result;
      if (tipo === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          Alert.alert('Permiso denegado', 'Se necesita acceso a la cámara');
          return;
        }
        result = await ImagePicker.launchCameraAsync({
          allowsEditing: true,
          quality: 0.8,
          base64: true,
        });
      } else {
        result = await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsEditing: true,
          quality: 0.8,
          base64: true,
        });
      }
      if (!result.canceled && result.assets[0].uri) {
        setManualImageUri(result.assets[0].uri);
        const base64Comprimido = await comprimirImagenParaStorage(result.assets[0].uri);
        manualImageBase64Ref.current = base64Comprimido;
        setManualImageBase64(base64Comprimido);
      }
    } catch (error) {
      console.error('Error tomando foto manual:', error);
      Alert.alert('Error', 'No se pudo obtener la imagen');
    }
  };

  const processImageWithAI = async (base64Image) => {
    setProcessing(true);
    setMensajeReintentoIA('');
    const modelos = [{ nombre: 'gemini-2.5-flash' }];
    const MAX_REINTENTOS_POR_MODELO = 3;

    // La categoría YA NO se le pide a Gemini en esta llamada - mandar las
    // ~87 categorías de México en cada foto gasta muchos tokens de más
    // cuando casi siempre el catálogo local (México o tu inventario) ya
    // la resuelve gratis. Solo si ninguno de los dos la reconoce, se le
    // pregunta a Gemini por texto (pedirCategoriaAGemini, mucho más barato
    // que repetirlo en cada foto).
    const getPrompt = () => `Analiza esta imagen de medicamento y extrae JSON:
{
  "nombre": "nombre del medicamento",
  "presentacion": "presentación (ej: Tabletas 500mg)",
  "vencimiento": "fecha en YYYY-MM-DD"
}
Responde ÚNICAMENTE con el JSON, sin texto adicional ni marcas de markdown.`;

    const apiKey = await AsyncStorage.getItem('gemini_api_key');
    if (!apiKey) {
      Alert.alert('Error', 'Configura tu API Key de Gemini primero');
      setStep('capture');
      setProcessing(false);
      return false;
    }

    const intentarConModelo = async (modelo, intento) => {
      console.log(`🔄 Intento ${intento} con modelo ${modelo.nombre}`);
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelo.nombre}:generateContent?key=${apiKey}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [
                {
                  parts: [
                    { text: getPrompt() },
                    { inline_data: { mime_type: 'image/jpeg', data: base64Image } },
                  ],
                },
              ],
              generationConfig: { temperature: 0.2, response_mime_type: 'application/json' },
            }),
            signal: controller.signal,
          }
        );
        clearTimeout(timeoutId);
        // 503 = Gemini saturado (vale la pena esperar y reintentar). Otros
        // códigos (401/403 API Key inválida, 400 solicitud mal formada,
        // etc.) NUNCA se arreglan solos reintentando - hay que avisar de
        // una vez, no perder tiempo esperando en vano.
        if (!response.ok) {
          return { success: false, status: response.status, error: `HTTP ${response.status}` };
        }
        const data = await response.json();
        let text = data.candidates?.[0]?.content?.parts?.[0]?.text || '';
        text = text
          .replace(/```json\n?/g, '')
          .replace(/```\n?/g, '')
          .trim();
        const aiData = JSON.parse(text);
        return { success: true, data: aiData };
      } catch (error) {
        clearTimeout(timeoutId);
        // Un timeout (abort) o un fallo de red sí vale la pena reintentar;
        // un JSON mal formado, con el modo JSON forzado ya activado, sería
        // rarísimo, pero tampoco cuesta nada intentar una vez más.
        return { success: false, status: null, error: error.message };
      }
    };

    for (const modelo of modelos) {
      for (let intento = 1; intento <= MAX_REINTENTOS_POR_MODELO; intento++) {
        const resultado = await intentarConModelo(modelo, intento);
        if (resultado.success) {
          setMensajeReintentoIA('');
          // La foto ya no trae categoría (para ahorrar tokens) - se busca
          // aparte, en cascada: 1) catálogo de México, 2) tu propio
          // inventario, 3) solo si ninguno la reconoce, se le pregunta a
          // Gemini por texto (mucho más barato que mandar la lista de
          // categorías en cada foto).
          const nombreDetectado = resultado.data.nombre || '';
          let categoriaFinal = '';
          let avisoCategoria = '';

          if (nombreDetectado) {
            const encontrado = await buscarCategoriaLocal(nombreDetectado);
            if (encontrado) {
              categoriaFinal = encontrado.categoria;
              avisoCategoria = encontrado.aviso || '';
            } else {
              const porIA = await pedirCategoriaAGemini(nombreDetectado);
              if (porIA) categoriaFinal = porIA;
            }
          }

          setFormData({
            nombre: nombreDetectado,
            presentacion: resultado.data.presentacion || '',
            categoria: categoriaFinal,
            cantidad: '',
            vencimiento: resultado.data.vencimiento || '',
            ubicacion: '',
          });
          setStep('form');
          setProcessing(false);
          if (avisoCategoria) Alert.alert('Revisa la ubicación', avisoCategoria);
          return true;
        }

        // Fallo. Si es un error que nunca se arregla reintentando
        // (cualquier 4xx: API Key inválida, solicitud mal formada, etc.),
        // no tiene sentido esperar - se corta de una vez.
        const esErrorPermanente = resultado.status && resultado.status >= 400 && resultado.status < 500;
        if (esErrorPermanente) {
          console.log(`❌ Error permanente (${resultado.status}), no vale la pena reintentar`);
          break;
        }

        if (intento < MAX_REINTENTOS_POR_MODELO) {
          const esperaSegundos = resultado.status === 503 ? intento * 3 : 3;
          setMensajeReintentoIA(
            resultado.status === 503
              ? `IA ocupada, reintentando (${intento + 1} de ${MAX_REINTENTOS_POR_MODELO})...`
              : `Reintentando (${intento + 1} de ${MAX_REINTENTOS_POR_MODELO})...`
          );
          await new Promise((r) => setTimeout(r, esperaSegundos * 1000));
        }
      }
    }

    setMensajeReintentoIA('');

    Alert.alert('Error', 'No se pudo procesar la imagen. Ingresa los datos manualmente.', [
      { text: 'Manual', onPress: () => setStep('form') },
      { text: 'Cancelar', onPress: () => setStep('capture') },
    ]);
    setProcessing(false);
    return false;
  };

  // ==================== FUNCIONES DE GUARDADO ====================
  const saveNewMedicamento = async (medData) => {
    try {
      const userName = getUserName();
      const imagenFinal = imageBase64Ref.current || imageBase64 || null;

      let ubicacionFinal = medData.ubicacion || '';
      if (medData.categoria) {
        const ubicacionDesdeCategoria = await obtenerUbicacionDesdeCategoria(medData.categoria);
        if (ubicacionDesdeCategoria) ubicacionFinal = ubicacionDesdeCategoria;
      }

      const medDataWithUser = {
        nombre: medData.nombre,
        presentacion: medData.presentacion || '',
        categoria: medData.categoria || '',
        cantidad: parseInt(medData.cantidad),
        vencimiento: medData.vencimiento,
        ubicacion: ubicacionFinal,
        imagen: imagenFinal,
        userName: userName,
        userId: userName,
        activo: true,
        fechaBaja: null,
        fechaRegistro: new Date().toISOString(),
      };

      const result = await medicamentoCreate(medDataWithUser);
      await registrarHistory(
        result.id,
        new Date().toISOString(),
        userName,
        'Añadiendo',
        parseInt(medData.cantidad),
        medData.nombre
      );
      await cargarUltimoMedicamento();
      Alert.alert('Éxito', 'Medicamento registrado correctamente', [
        { text: 'OK', onPress: resetForm },
      ]);
    } catch (error) {
      console.error('Error guardando:', error);
      Alert.alert('Error', error.message || 'No se pudo guardar el medicamento');
    }
  };

  const saveManualMedicamento = async () => {
    if (!manualFormData.nombre?.trim()) {
      Alert.alert('Error', 'El nombre del medicamento es obligatorio');
      return;
    }
    if (!manualFormData.cantidad || parseInt(manualFormData.cantidad) <= 0) {
      Alert.alert('Error', 'Ingresa una cantidad válida');
      return;
    }
    const fusionM = fusionVigente(fusionManual, manualFormData) ? fusionManual : null;
    if (!manualFormData.vencimiento && !fusionM) {
      Alert.alert('Error', 'La fecha de vencimiento es obligatoria');
      return;
    }

    // Reabastecimiento: solo se suma la cantidad al medicamento elegido.
    if (fusionM) {
      setIsSaving(true);
      try {
        await fusionarConExistente(
          fusionM,
          parseInt(manualFormData.cantidad, 10),
          true,
          manualFormData.ubicacion
        );
      } catch (error) {
        console.error('Error sumando cantidad:', error);
        Alert.alert('Error', error.message || 'No se pudo sumar la cantidad');
      } finally {
        setIsSaving(false);
      }
      return;
    }

    try {
      const userName = getUserName();
      const imagenFinal = manualImageBase64Ref.current || manualImageBase64 || null;

      let ubicacionFinal = manualFormData.ubicacion?.trim() || '';
      if (manualFormData.categoria) {
        const ubicacionDesdeCategoria = await obtenerUbicacionDesdeCategoria(
          manualFormData.categoria
        );
        if (ubicacionDesdeCategoria) {
          ubicacionFinal = ubicacionDesdeCategoria;
          setManualFormData((prev) => ({ ...prev, ubicacion: ubicacionFinal }));
        }
      }

      // Preparar los datos del medicamento
      const medicamentoData = {
        nombre: manualFormData.nombre.trim(),
        presentacion: manualFormData.presentacion?.trim() || 'No especificada',
        categoria: manualFormData.categoria?.trim() || 'Sin categoría',
        cantidad: parseInt(manualFormData.cantidad),
        vencimiento: manualFormData.vencimiento,
        ubicacion: ubicacionFinal,
        activo: true,
        userId: userName,
        userName: userName,
        fechaRegistro: new Date().toISOString(),
      };

      // Agregar imagen si existe (como base64)
      if (imagenFinal) {
        medicamentoData.imagen = imagenFinal;
      }

      // Agregar audio si existe (como base64)
      if (audioBase64) {
        medicamentoData.audio = audioBase64;
        console.log('🎵 Audio agregado al medicamento, tamaño:', audioBase64.length);
      }

      // Crear el medicamento con todos los datos (incluyendo audio)
      const result = await medicamentoCreate(medicamentoData);
      console.log('✅ Medicamento creado, ID:', result.id);

      // Registrar en history
      await registrarHistory(
        result.id,
        new Date().toISOString(),
        userName,
        'Añadiendo',
        parseInt(manualFormData.cantidad),
        manualFormData.nombre
      );

      await cargarUltimoMedicamento();

      Alert.alert('Éxito', 'Medicamento registrado correctamente');

      // Limpiar formulario
      setManualFormData({
        nombre: '',
        presentacion: '',
        categoria: '',
        cantidad: '',
        vencimiento: '',
        ubicacion: '',
      });
      setManualImageUri(null);
      setManualImageBase64(null);
      manualImageBase64Ref.current = null;
      setAudioUri(null);
      setAudioFileInfo(null);
      setAudioBase64(null);
      if (sound) await sound.unloadAsync();
      setSound(null);
      setManualModalVisible(false);
    } catch (error) {
      console.error('Error guardando:', error);
      Alert.alert('Error', error.message || 'No se pudo guardar el medicamento');
    }
  };

  const resetForm = () => {
    setStep('capture');
    setFusionFoto(null);
    setSinFvFoto(false);
    setImageUri(null);
    setImageBase64(null);
    imageBase64Ref.current = null;
    setFormData({
      nombre: '',
      presentacion: '',
      categoria: '',
      cantidad: '',
      vencimiento: '',
      ubicacion: '',
    });
  };

  const handleSaveNewMed = async () => {
    if (isSaving || comprimiendo) return;
    const fusionF = fusionVigente(fusionFoto, formData) ? fusionFoto : null;
    if (!formData.nombre || !formData.cantidad || (!formData.vencimiento && !fusionF)) {
      Alert.alert('Error', 'Completa los campos obligatorios');
      return;
    }

    // Reabastecimiento: solo se suma la cantidad al medicamento elegido.
    if (fusionF) {
      const cantidadF = parseInt(formData.cantidad, 10);
      if (isNaN(cantidadF) || cantidadF <= 0) {
        Alert.alert('Error', 'Ingresa una cantidad válida');
        return;
      }
      setIsSaving(true);
      try {
        await fusionarConExistente(fusionF, cantidadF, false, formData.ubicacion);
      } catch (error) {
        console.error('Error sumando cantidad:', error);
        Alert.alert('Error', error.message || 'No se pudo sumar la cantidad');
      } finally {
        setIsSaving(false);
      }
      return;
    }

    const medData = {
      nombre: formData.nombre.trim(),
      presentacion: formData.presentacion.trim() || 'No especificada',
      categoria: formData.categoria.trim() || 'Sin categoría',
      cantidad: parseInt(formData.cantidad),
      vencimiento: formData.vencimiento,
      ubicacion: formData.ubicacion.trim() || '',
      activo: true,
      fechabaja: null,
    };

    setIsSaving(true);
    setCheckingDuplicate(true);

    try {
      const duplicate = await checkForDuplicates(medData);
      setCheckingDuplicate(false);
      if (duplicate) {
        if (duplicate.activo === false) {
          Alert.alert('Medicamento Inactivo Encontrado', '¿Deseas reactivarlo?', [
            { text: 'Crear nuevo', onPress: () => saveNewMedicamento(medData) },
            {
              text: 'Reactivar',
              onPress: () => reactivarMedicamento(duplicate.id, medData.cantidad),
            },
            { text: 'Cancelar', style: 'cancel' },
          ]);
        } else {
          // Mismo nombre y presentación ya activo, pero el usuario no lo eligió
          // para sumarle cantidad: se guarda como registro nuevo (otro lote).
          await saveNewMedicamento(medData);
        }
      } else {
        await saveNewMedicamento(medData);
      }
    } catch (error) {
      console.error('Error verificando duplicados:', error);
      Alert.alert('Error', 'No se pudo verificar duplicados');
    } finally {
      setIsSaving(false);
    }
  };

  const checkForDuplicates = async (medData) => {
    try {
      const items = await medicamentosList();
      const nombreNorm = (medData.nombre || '').trim().toLowerCase();
      const presentacionNorm = (medData.presentacion || '').trim().toLowerCase();
      return (
        items.find(
          (m) =>
            (m.nombre || '').trim().toLowerCase() === nombreNorm &&
            (m.presentacion || '').trim().toLowerCase() === presentacionNorm
        ) || null
      );
    } catch (error) {
      return null;
    }
  };

  const reactivarMedicamento = async (medId, cantidadNueva) => {
    try {
      await medicamentoUpdate(medId, {
        activo: true,
        cantidad: cantidadNueva,
        fechaBaja: null,
        fechaReactivacion: new Date().toISOString(),
        reactivadoPor: getUserName(),
      });
      await cargarUltimoMedicamento();
      Alert.alert('Éxito', 'Medicamento reactivado correctamente', [
        { text: 'OK', onPress: resetForm },
      ]);
    } catch (error) {
      Alert.alert('Error', 'No se pudo reactivar el medicamento');
    }
  };

  // Al salir del campo "nombre" sin haber usado ningún botón de IA (formulario
  // 100% manual), intentar sugerir categoría+ubicación por nombre parecido.
  // Silencioso: solo actúa si la categoría sigue vacía, y no interrumpe con
  // ninguna alerta - la persona simplemente ve el campo ya lleno.
  // Busca categoría SIN gastar ni una llamada a la IA: primero en el
  // catálogo de México (traducida a categoría propia), luego en tu propio
  // inventario ya registrado. Devuelve null si ninguno la reconoce.
  const buscarCategoriaLocal = async (nombre) => {
    // 1) Catálogo de México (traducido a las categorías del catálogo propio,
    // que son las que tienen ubicación asignada).
    const matchMexico = await catalogoMexicoBuscar(nombre);
    const catMexico = matchMexico?.categoria
      ? await traducirCategoriaMexico(matchMexico.categoria)
      : null;

    // 2) Tu inventario (nombre igual o parecido).
    const propio = await buscarCategoriaEnInventario(nombre);
    const catPropia = propio?.categoria || null;

    const msgMexico = `(del catálogo de México, por "${matchMexico?.nombre}")`;
    const msgPropio = `(de tu inventario: "${propio?.nombreParecido}")`;

    // Las dos existen y no coinciden: que decida el usuario.
    if (catMexico && catPropia && normTxt(catMexico) !== normTxt(catPropia)) {
      const eligio = await new Promise((resolve) => {
        Alert.alert(
          'Dos categorías posibles',
          `"${nombre}"\n\nMéxico: ${catMexico}\nTu inventario: ${catPropia}\n\n¿Cuál usar?`,
          [
            { text: 'México', onPress: () => resolve('mexico') },
            { text: 'Mi inventario', onPress: () => resolve('propio') },
          ],
          { cancelable: false }
        );
      });
      if (eligio === 'propio') return await armarResultadoPropio(catPropia, msgPropio);
      return { categoria: catMexico, mensaje: msgMexico };
    }

    if (catMexico) return { categoria: catMexico, mensaje: msgMexico };
    if (catPropia) return await armarResultadoPropio(catPropia, msgPropio);
    return null;
  };

  // Una categoría que solo salió del inventario puede no estar en el catálogo
  // de categorías: entonces no tiene ubicación y hay que avisar.
  const armarResultadoPropio = async (categoria, mensaje) => {
    let enCatalogo = null;
    try {
      enCatalogo = await categoriaGetByNombre(categoria);
    } catch (e) {
      enCatalogo = null;
    }
    return {
      categoria,
      mensaje,
      aviso: enCatalogo
        ? ''
        : `La categoría "${categoria}" salió de tu inventario y no está en el catálogo de categorías, por eso la Ubicación quedó en blanco. Ajústala a mano.`,
    };
  };

  // Le pregunta a Gemini SOLO la categoría (texto, barato) - se usa nada
  // más cuando buscarCategoriaLocal() no encontró nada. Reintenta ante 503
  // (Gemini saturado); devuelve null si falla del todo.
  const pedirCategoriaAGemini = async (nombre, intento = 1) => {
    try {
      const apiKey = await AsyncStorage.getItem('gemini_api_key');
      if (!apiKey) return null;

      const categoriasDisponibles = await catalogoMexicoCategoriasDisponibles();
      const usaListaCerrada = categoriasDisponibles.length > 0;
      const textoPrompt = usaListaCerrada
        ? `Cuál es la categoría farmacológica de "${nombre}"? Responde ÚNICAMENTE con el texto EXACTO de una de estas opciones (cópialo tal cual):\n${categoriasDisponibles.map((c) => `- ${c}`).join('\n')}\nSi ninguna aplica, responde "Otros".`
        : `Cuál es la categoría farmacológica de "${nombre}"? Responde SOLO con una palabra de la lista: Analgésico, Antibiótico, Antiinflamatorio, Antihipertensivo, Antidiabético, Antihistamínico, Antidepresivo, Ansiolítico, Anticonvulsivante, Anticoagulante, Broncodilatador, Corticosteroide, Diurético, Laxante, Otros.`;

      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: textoPrompt }] }] }),
        }
      );
      if (response.status === 503 && intento < 3) {
        await new Promise((r) => setTimeout(r, intento * 1000));
        return pedirCategoriaAGemini(nombre, intento + 1);
      }
      if (!response.ok) return null;
      const data = await response.json();
      let categoria = 'Otros';
      if (data.candidates?.[0]) categoria = data.candidates[0].content.parts[0].text.trim();
      if (categoria.length > 60) categoria = 'Otros';
      if (usaListaCerrada) categoria = await traducirCategoriaMexico(categoria);
      return categoria;
    } catch (error) {
      if (intento < 3) {
        await new Promise((r) => setTimeout(r, intento * 1000));
        return pedirCategoriaAGemini(nombre, intento + 1);
      }
      return null;
    }
  };

  // Búsqueda de posibles duplicados al escribir el nombre (con pausa para no
  // consultar en cada tecla).
  useEffect(() => {
    let cancelado = false;
    const t = setTimeout(async () => {
      const r = await buscarCoincidenciasNombre(formData.nombre);
      if (!cancelado) setCoincidenciasFoto(r);
    }, 400);
    return () => {
      cancelado = true;
      clearTimeout(t);
    };
  }, [formData.nombre]);

  useEffect(() => {
    let cancelado = false;
    const t = setTimeout(async () => {
      const r = await buscarCoincidenciasNombre(manualFormData.nombre);
      if (!cancelado) setCoincidenciasManual(r);
    }, 400);
    return () => {
      cancelado = true;
      clearTimeout(t);
    };
  }, [manualFormData.nombre]);

  // ── Reabastecimiento: elegir un medicamento existente y sumarle cantidad ──
  const normTxt = (t) =>
    (t || '')
      .toString()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  // Quedarse con AAAA-MM-DD: las fechas pueden venir como "2026-03-01T00:00:00Z"
  // o "2026-03-01 00:00:00.000Z" (carga del papel).
  const fvCorto = (v) => {
    const t = (v || '').toString().trim();
    const m = t.match(/^\d{4}-\d{2}-\d{2}/);
    return m ? m[0] : t;
  };
  const fvBonito = (v) => {
    const c = fvCorto(v);
    if (!c) return 'Sin FV';
    const [a, m, d] = c.split('-');
    return d && m && a ? `${d}/${m}/${a}` : c;
  };

  // La fusión solo vale mientras nombre, presentación y FV del formulario
  // sigan siendo idénticos a los del elegido (si el usuario cambia uno, deja
  // de ser "el mismo medicamento" y se guarda como nuevo).
  const fusionVigente = (fusion, form) =>
    !!fusion &&
    normTxt(form.nombre) === normTxt(fusion.nombre) &&
    normTxt(form.presentacion) === normTxt(fusion.presentacion) &&
    fvCorto(form.vencimiento) === fvCorto(fusion.vencimiento);

  const alternarFusion = (m, esManual) => {
    const actual = esManual ? fusionManual : fusionFoto;
    const setFusion = esManual ? setFusionManual : setFusionFoto;
    const setForm = esManual ? setManualFormData : setFormData;
    if (actual?.id === m.id) {
      setFusion(null);
      return;
    }
    setFusion({
      id: m.id,
      nombre: m.nombre,
      presentacion: m.presentacion || '',
      vencimiento: fvCorto(m.vencimiento),
      cantidad: Number(m.cantidad) || 0,
      activo: m.activo !== false,
    });
    setForm((prev) => ({
      ...prev,
      nombre: m.nombre,
      presentacion: m.presentacion || '',
      vencimiento: fvCorto(m.vencimiento),
      // Categoría y ubicación: la del registro si tiene valor; si no, la ya escrita.
      categoria: m.categoria || prev.categoria,
      ubicacion: m.ubicacion || prev.ubicacion,
    }));
  };

  const fusionarConExistente = async (fusion, cantidadNueva, esManual, ubicacionForm = '') => {
    const actual = await medicamentoGetOne(fusion.id);
    if (!actual) throw new Error('El medicamento elegido ya no existe');
    const inactivo = actual.activo === false;
    const anterior = Number(actual.cantidad) || 0;
    const total = inactivo ? cantidadNueva : anterior + cantidadNueva;
    const ahora = new Date().toISOString();
    const usuario = getUserName();
    // Si el registro no tenía ubicación y en la entrada se puso una, se guarda.
    const extraUbicacion =
      !(actual.ubicacion || '').trim() && (ubicacionForm || '').trim()
        ? { ubicacion: ubicacionForm.trim() }
        : {};

    await medicamentoUpdate(
      fusion.id,
      inactivo
        ? {
            activo: true,
            cantidad: total,
            fechaBaja: null,
            fechaReactivacion: ahora,
            reactivadoPor: usuario,
            ...extraUbicacion,
          }
        : { cantidad: total, fechaEdicion: ahora, editadoPor: usuario, ...extraUbicacion }
    );
    await registrarHistory(
      fusion.id,
      ahora,
      usuario,
      inactivo ? 'Reactivando' : 'Añadiendo',
      cantidadNueva,
      actual.nombre
    );
    await cargarUltimoMedicamento();

    const cerrar = () => {
      if (esManual) {
        setFusionManual(null);
        cerrarModalManual();
      } else {
        setFusionFoto(null);
        resetForm();
      }
    };
    Alert.alert(
      'Éxito',
      inactivo
        ? `${actual.nombre} reactivado con ${total} unidades.`
        : `${actual.nombre}: ${anterior} + ${cantidadNueva} = ${total} unidades.`,
      [{ text: 'OK', onPress: cerrar }]
    );
  };

  const renderCoincidencias = (lista, esManual) => {
    if (!lista || lista.length === 0) return null;
    const form = esManual ? manualFormData : formData;
    const fusion = esManual ? fusionManual : fusionFoto;
    const fvForm = fvCorto(form.vencimiento);
    const sinFv = (esManual ? sinFvManual : sinFvFoto) && !fvForm;
    const setSinFv = esManual ? setSinFvManual : setSinFvFoto;

    // Aún sin FV: solo una nota gris (y el botón para medicamentos sin FV).
    if (!fvForm && !sinFv) {
      return (
        <View style={styles.avisoGris}>
          <Text style={styles.avisoGrisTexto}>
            Hay {lista.length} {lista.length === 1 ? 'registro parecido' : 'registros parecidos'} en
            el inventario. Escribe el FV para ver si coincide alguno.
          </Text>
          <TouchableOpacity onPress={() => setSinFv(true)} style={styles.avisoGrisBoton}>
            <Text style={styles.avisoGrisBotonTexto}>Este medicamento no tiene FV</Text>
          </TouchableOpacity>
        </View>
      );
    }

    // Con FV: solo los parecidos con el MISMO mes y año (activos e inactivos).
    // Sin FV: solo los parecidos que tampoco tienen FV.
    const candidatos = lista.filter((m) =>
      sinFv ? !fvCorto(m.vencimiento) : fvCorto(m.vencimiento).slice(0, 7) === fvForm.slice(0, 7)
    );

    if (candidatos.length === 0) {
      if (!sinFv) return null;
      return (
        <View style={styles.avisoGris}>
          <Text style={styles.avisoGrisTexto}>
            No hay registros parecidos sin FV. Para crear uno nuevo escribe su FV.
          </Text>
          <TouchableOpacity onPress={() => setSinFv(false)} style={styles.avisoGrisBoton}>
            <Text style={styles.avisoGrisBotonTexto}>Sí tiene FV</Text>
          </TouchableOpacity>
        </View>
      );
    }

    const vigente = fusionVigente(fusion, form);
    const cantNueva = parseInt(form.cantidad, 10);
    const cantValida = !isNaN(cantNueva) && cantNueva > 0;

    return (
      <View style={styles.avisoDuplicado}>
        <Text style={styles.avisoDuplicadoTitulo}>
          {sinFv
            ? 'Parecidos sin FV'
            : `Parecidos con el mismo mes y año de FV (${fvForm.slice(5, 7)}/${fvForm.slice(0, 4)})`}
          . Toca el que acaba de llegar para sumarle la cantidad:
        </Text>
        {candidatos.map((m) => {
          const elegida = vigente && fusion?.id === m.id;
          // Etiquetas informativas: la fila SIEMPRE se puede elegir.
          const presDistinta =
            !!form.presentacion?.trim() && normTxt(form.presentacion) !== normTxt(m.presentacion);
          const nombreDistinto = normTxt(form.nombre) !== normTxt(m.nombre);
          return (
            <TouchableOpacity
              key={m.id}
              onPress={() => alternarFusion(m, esManual)}
              style={[styles.avisoDuplicadoFila, elegida && styles.avisoDuplicadoFilaElegida]}
            >
              <Text style={styles.avisoDuplicadoItem}>
                {elegida ? '✔ ' : '• '}
                {m.nombre}
                {m.presentacion ? ` — ${m.presentacion}` : ''}
              </Text>
              <Text style={styles.avisoDuplicadoDetalle}>
                FV: {fvBonito(m.vencimiento)} · {m.cantidad ?? 0} u.
                {m.activo === false ? ' · INACTIVO' : ''}
              </Text>
              {!elegida && (presDistinta || nombreDistinto) && (
                <Text style={styles.avisoDuplicadoEtiqueta}>
                  {nombreDistinto && presDistinta
                    ? 'Nombre y presentación distintos a lo escrito'
                    : nombreDistinto
                      ? 'Nombre distinto al escrito'
                      : 'Presentación distinta a la escrita'}
                  : al elegirlo se usan los de este registro
                </Text>
              )}
            </TouchableOpacity>
          );
        })}
        {vigente ? (
          <>
            <Text style={styles.avisoDuplicadoExplica}>
              {fusion.activo
                ? cantValida
                  ? `Se sumará a las ${fusion.cantidad} unidades actuales: ${fusion.cantidad} + ${cantNueva} = ${fusion.cantidad + cantNueva}.`
                  : `Escribe la cantidad que llegó. Se sumará a las ${fusion.cantidad} unidades actuales.`
                : cantValida
                  ? `Estaba inactivo. Se reactivará con ${cantNueva} unidades.`
                  : 'Estaba inactivo. Escribe la cantidad que llegó: se reactivará con esa cantidad.'}
            </Text>
            <Text style={styles.avisoDuplicadoPie}>
              Se conserva la fecha de vencimiento del registro existente ({fvBonito(fusion.vencimiento)}).
            </Text>
          </>
        ) : (
          <Text style={styles.avisoDuplicadoPie}>
            Si ninguno es el mismo (otro lote o presentación), sigue y se guardará como nuevo.
          </Text>
        )}
      </View>
    );
  };

  const sugerirCategoriaAlSalirDelNombre = async (esManual) => {
    const nombreActual = (esManual ? manualFormData.nombre : formData.nombre)?.trim();
    const categoriaActual = esManual ? manualFormData.categoria : formData.categoria;
    if (!nombreActual || categoriaActual) return;

    const aplicar = async (categoria) => {
      const ubicacion = await obtenerUbicacionDesdeCategoria(categoria);
      if (esManual) {
        setManualFormData((prev) =>
          prev.categoria ? prev : { ...prev, categoria, ubicacion: ubicacion || prev.ubicacion }
        );
      } else {
        setFormData((prev) =>
          prev.categoria ? prev : { ...prev, categoria, ubicacion: ubicacion || prev.ubicacion }
        );
      }
    };

    const encontrado = await buscarCategoriaLocal(nombreActual);
    if (encontrado) {
      await aplicar(encontrado.categoria);
      if (encontrado.aviso) Alert.alert('Revisa la ubicación', encontrado.aviso);
      return;
    }

    // Nada local la reconoce - se le pregunta a Gemini antes de rendirse
    // (silencioso, pero con el mismo spinner que usa el botón explícito,
    // para que se note que está buscando y no se sienta "colgado").
    setConsultandoCategoria(true);
    try {
      const categoria = await pedirCategoriaAGemini(nombreActual);
      if (categoria) await aplicar(categoria);
    } finally {
      setConsultandoCategoria(false);
    }
  };

  // Botón explícito "sugerir categoría con IA" en el formulario manual. A
  // diferencia de la foto, aquí YA se tiene el nombre real (lo escribió la
  // persona) - así que el orden es: 1) México por nombre (instantáneo, sin
  // gastar ni una llamada a la IA), 2) recién ahí preguntarle a Gemini
  // (usando la lista real de categorías, igual que en la foto), 3) si la
  // IA falla del todo, tu propio inventario por nombre parecido.
  // Deja el formulario manual completamente en blanco - se usa al abrir (por
  // si quedó algo de una vez anterior sin guardar) y al cerrar sin guardar.
  const resetManualForm = () => {
    setManualFormData({
      nombre: '',
      presentacion: '',
      categoria: '',
      cantidad: '',
      vencimiento: '',
      ubicacion: '',
    });
    setFusionManual(null);
    setSinFvManual(false);
    setManualImageUri(null);
    setManualImageBase64(null);
    manualImageBase64Ref.current = null;
    setAudioUri(null);
    setAudioFileInfo(null);
    setAudioBase64(null);
  };

  const cerrarModalManual = () => {
    resetManualForm();
    setManualModalVisible(false);
  };

  const consultarCategoriaPorTexto = async (nombreMedicamento, esManual = false) => {
    if (!nombreMedicamento?.trim()) {
      Alert.alert('Error', 'Primero ingresa el nombre del medicamento');
      return;
    }
    setConsultandoCategoria(true);

    const aplicarCategoria = async (categoria, mensaje) => {
      if (esManual) {
        setManualFormData((prev) => ({ ...prev, categoria }));
        const ubicacion = await obtenerUbicacionDesdeCategoria(categoria);
        if (ubicacion) setManualFormData((prev) => ({ ...prev, ubicacion }));
      } else {
        setFormData((prev) => ({ ...prev, categoria }));
        const ubicacion = await obtenerUbicacionDesdeCategoria(categoria);
        if (ubicacion) setFormData((prev) => ({ ...prev, ubicacion }));
      }
      Alert.alert('Categoría sugerida', mensaje ? `"${categoria}"\n${mensaje}` : `"${categoria}"`);
    };

    try {
      // 1) México y tu propio inventario, sin gastar ni una llamada a la IA
      const encontrado = await buscarCategoriaLocal(nombreMedicamento);
      if (encontrado) {
        const textoMensaje = encontrado.aviso
          ? `${encontrado.mensaje}\n\n${encontrado.aviso}`
          : encontrado.mensaje;
        await aplicarCategoria(encontrado.categoria, textoMensaje);
        return;
      }

      // 2) Ninguno lo reconoce - recién ahí se le pregunta a Gemini
      const apiKey = await AsyncStorage.getItem('gemini_api_key');
      if (!apiKey) {
        Alert.alert('Error', 'Configura tu API Key de Gemini primero');
        return;
      }
      const categoria = await pedirCategoriaAGemini(nombreMedicamento);
      if (categoria) {
        await aplicarCategoria(categoria);
      } else {
        Alert.alert('Error', 'No se pudo obtener la categoría. Selecciona manualmente.');
      }
    } finally {
      setConsultandoCategoria(false);
    }
  };

  // ==================== RENDER ====================
  if (!permission) {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size={50} color="#7C3AED" />
        <Text style={styles.loadingText}>Solicitando permisos de cámara...</Text>
      </View>
    );
  }

  if (step === 'camera') {
    return (
      <SafeAreaView style={styles.cameraContainer}>
        <TouchableOpacity style={styles.cameraClose} onPress={() => setStep('capture')}>
          <X color="white" size={28} />
        </TouchableOpacity>
        <CameraView ref={cameraRef} style={styles.cameraView} facing="back" />
        <View style={styles.cameraOverlay}>
          <View style={styles.cameraFrame} />
          <Text style={styles.cameraHint}>Centra la etiqueta del medicamento</Text>
        </View>
        <View style={styles.cameraControls}>
          <TouchableOpacity style={styles.captureButton} onPress={takePicture}>
            <View style={styles.captureButtonInner} />
          </TouchableOpacity>
        </View>
      </SafeAreaView>
    );
  }

  if (step === 'processing') {
    return (
      <View style={styles.centered}>
        <ActivityIndicator size={50} color="#7C3AED" />
        <Text style={styles.processingText}>{mensajeReintentoIA || 'Analizando imagen con IA...'}</Text>
        <Text style={styles.processingSubtext}>Esto tomará unos segundos</Text>
      </View>
    );
  }

  if (step === 'form') {
    return (
      <KeyboardAvoidingScrollView>
        <View style={styles.formHeader}>
          <TouchableOpacity style={styles.backButton} onPress={resetForm}>
            <X color="#6B7280" size={24} />
          </TouchableOpacity>
          <Text style={styles.formTitle}>Completa los datos</Text>
          <View style={{ width: 40 }} />
        </View>
        {imageUri && <Image source={{ uri: imageUri }} style={styles.previewImageSmall} />}
        <View style={styles.form}>
          <View style={styles.inputGroup}>
            <Text style={styles.label}>Nombre del medicamento *</Text>
            <View style={styles.rowConBoton}>
              <View style={styles.nombreInputContainer}>
                <TextInput
                  style={styles.input}
                  value={formData.nombre}
                  onChangeText={(t) =>
                    setFormData((prev) => ({ ...prev, nombre: t, categoria: '', ubicacion: '' }))
                  }
                  onBlur={() => sugerirCategoriaAlSalirDelNombre(false)}
                  placeholder="Ej: Paracetamol"
                />
              </View>
              <TouchableOpacity
                style={styles.aiButton}
                onPress={() => consultarCategoriaPorTexto(formData.nombre, false)}
                disabled={consultandoCategoria}
              >
                {consultandoCategoria ? (
                  <ActivityIndicator size="small" color="#7C3AED" />
                ) : (
                  <Sparkles size={20} color="#7C3AED" />
                )}
              </TouchableOpacity>
            </View>
          </View>
          <View style={styles.inputGroup}>
            <Text style={styles.label}>Presentación</Text>
            <TextInput
              style={styles.input}
              value={formData.presentacion}
              onChangeText={(t) => setFormData({ ...formData, presentacion: t })}
              placeholder="Ej: Tabletas 500mg"
            />
          </View>
          <View style={styles.inputGroup}>
            <Text style={styles.label}>Categoría</Text>
            <CategoriaPicker
              value={formData.categoria}
              onChange={(text) => setFormData({ ...formData, categoria: text })}
              placeholder="Seleccionar categoría"
              showLabel={false}
            />
          </View>
          <View style={styles.row}>
            <View style={[styles.inputGroup, { flex: 1, marginRight: 10 }]}>
              <Text style={styles.label}>Cantidad *</Text>
              <TextInput
                style={styles.input}
                value={formData.cantidad}
                onChangeText={(t) => setFormData({ ...formData, cantidad: t })}
                keyboardType="numeric"
                placeholder="Ej: 50"
              />
            </View>
            <View style={[styles.inputGroup, { flex: 1 }]}>
              <Text style={styles.label}>Vencimiento *</Text>
              <DatePickerInput
                label=""
                value={formData.vencimiento}
                onChange={(date) => setFormData({ ...formData, vencimiento: date })}
                required={true}
              />
            </View>
          </View>
          {renderCoincidencias(coincidenciasFoto, false)}
          <View style={styles.inputGroup}>
            <Text style={styles.label}>Ubicación</Text>
            <UbicacionPicker
              value={formData.ubicacion}
              onChange={(v) => setFormData({ ...formData, ubicacion: v })}
              showLabel={false}
            />
          </View>
          <TouchableOpacity
            style={styles.saveButton}
            onPress={handleSaveNewMed}
            disabled={checkingDuplicate || isSaving || comprimiendo}
          >
            {checkingDuplicate || isSaving || comprimiendo ? (
              <ActivityIndicator color="white" size="small" />
            ) : (
              <>
                <Check color="white" size={20} />
                <Text style={styles.saveButtonText}>Guardar Medicamento</Text>
              </>
            )}
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingScrollView>
    );
  }

  // ==================== CAPTURE PRINCIPAL CON MODAL ====================
  return (
    <>
      <ScrollView style={styles.container}>
        <View style={styles.header}>
          <Package color="#7C3AED" size={28} />
          <Text style={styles.title}>Registrar Medicamento</Text>
          <View style={{ width: 28 }} />
        </View>
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>¿Cómo quieres obtener la información?</Text>
          <View style={styles.cameraOptions}>
            <TouchableOpacity
              style={styles.cameraOption}
              onPress={() => {
                if (!permission.granted) requestPermission();
                else setStep('camera');
              }}
            >
              <CameraIcon color="#7C3AED" size={32} />
              <Text style={styles.cameraOptionText}>Tomar foto</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.cameraOption} onPress={pickImage}>
              <ImageIcon color="#7C3AED" size={32} />
              <Text style={styles.cameraOptionText}>Galería</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={styles.manualButton}
            onPress={() => {
              resetManualForm();
              setManualModalVisible(true);
            }}
          >
            <Text style={styles.manualButtonText}>📝 MANUAL CON AUDIO-IA</Text>
          </TouchableOpacity>
        </View>
        {imageUri && (
          <View style={styles.previewContainer}>
            {(processing || comprimiendo) && (
              <View style={styles.processingOverlay}>
                <ActivityIndicator color="white" size="large" />
                <Text style={styles.processingText}>
                  {comprimiendo ? 'Comprimiendo imagen...' : mensajeReintentoIA || 'Analizando imagen...'}
                </Text>
              </View>
            )}
            <Image source={{ uri: imageUri }} style={styles.previewImage} />
            <TouchableOpacity
              style={styles.clearImage}
              onPress={() => {
                setImageUri(null);
                setImageBase64(null);
                imageBase64Ref.current = null;
                setProcessing(false);
                setComprimiendo(false);
              }}
            >
              <X color="white" size={16} />
            </TouchableOpacity>
          </View>
        )}
        {ultimoMedicamento && (
          <View style={styles.ultimoMedicamentoSection}>
            <Text style={styles.ultimoMedicamentoTitle}>📋 ÚLTIMO MEDICAMENTO REGISTRADO</Text>
            <View style={[styles.ultimoCard, getStatusColor(ultimoMedicamento.vencimiento)]}>
              <View style={styles.ultimoCardHeader}>
                <View style={styles.ultimoInfo}>
                  <Text style={styles.ultimoNombre}>{ultimoMedicamento.nombre}</Text>
                  <Text style={styles.ultimoPresentation}>{ultimoMedicamento.presentacion}</Text>
                  <Text style={styles.ultimoCategory}>📋 {ultimoMedicamento.categoria}</Text>
                  {ultimoMedicamento.ubicacion && (
                    <Text style={styles.ultimoUbicacion}>📍 {ultimoMedicamento.ubicacion}</Text>
                  )}
                  <Text style={styles.ultimoUser}>
                    👤 Registrado por: {ultimoMedicamento.userName || ultimoMedicamento.username || 'usuario'}
                  </Text>
                </View>
                {ultimoMedicamento.imagen && (
                  <Image
                    source={{ uri: `data:image/jpeg;base64,${ultimoMedicamento.imagen}` }}
                    style={styles.ultimoImage}
                  />
                )}
              </View>
              <View style={styles.ultimoDetails}>
                <View style={styles.ultimoRow}>
                  <Text style={styles.ultimoLabel}>Cantidad:</Text>
                  <Text style={styles.ultimoValue}>{ultimoMedicamento.cantidad} uds</Text>
                </View>
                <View style={styles.ultimoRow}>
                  <Text style={styles.ultimoLabel}>Vencimiento:</Text>
                  <Text style={styles.ultimoValue}>
                    {new Date(ultimoMedicamento.vencimiento).toLocaleDateString()}
                  </Text>
                </View>
                <View style={styles.ultimoStatus}>
                  <View style={[styles.ultimoBadge, getStatusColor(ultimoMedicamento.vencimiento)]}>
                    <Text style={styles.ultimoStatusText}>
                      {getStatusText(ultimoMedicamento.vencimiento)}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          </View>
        )}
      </ScrollView>

      {/* MODAL MANUAL CON AUDIO */}
      <Modal
        visible={manualModalVisible}
        animationType="slide"
        transparent={true}
        statusBarTranslucent={true}
        hardwareAccelerated={true} // ← Agrega esto
        presentationStyle="overFullScreen" // ← Agrega esto para Android
        onRequestClose={cerrarModalManual}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <ScrollView>
              <View style={styles.modalHeader}>
                <Text style={styles.modalTitle}>Registrar Medicamento (Manual)</Text>
                <TouchableOpacity onPress={cerrarModalManual}>
                  <X color="#6B7280" size={24} />
                </TouchableOpacity>
              </View>
              <View style={styles.modalBody}>
                <Text style={[styles.label, { marginTop: 0 }]}>🎤 Dictado por Audio</Text>
                <View style={styles.audioControls}>
                  {!isRecording ? (
                    <TouchableOpacity style={styles.audioButtonRecord} onPress={startRecording}>
                      <Mic size={24} color="white" />
                      <Text style={styles.audioButtonText}>Grabar</Text>
                    </TouchableOpacity>
                  ) : (
                    <TouchableOpacity style={styles.audioButtonStop} onPress={stopRecording}>
                      <StopCircle size={24} color="white" />
                      <Text style={styles.audioButtonText}>Detener</Text>
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={styles.audioButtonSubir} onPress={pickAudioFile}>
                    <Upload size={24} color="white" />
                    <Text style={styles.audioButtonText}>Subir</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.audioButtonPlay}
                    onPress={playAudio}
                    disabled={!audioUri}
                  >
                    <Play size={24} color="white" />
                    <Text style={styles.audioButtonText}>Reproducir</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[
                      styles.audioButtonProcesar,
                      (!audioUri || processingAudio) && styles.audioButtonDisabled,
                    ]}
                    onPress={processAudioWithAI}
                    disabled={!audioUri || processingAudio}
                  >
                    {processingAudio ? (
                      <ActivityIndicator size="small" color="white" />
                    ) : (
                      <>
                        <Sparkles size={20} color="white" />
                        <Text style={styles.audioButtonText}>Procesar con IA</Text>
                      </>
                    )}
                  </TouchableOpacity>
                </View>
                {audioUri && !processingAudio && (
                  <Text style={styles.audioInfo}>Audio listo para procesar</Text>
                )}

                <Text style={styles.label}>Nombre del medicamento *</Text>
                <View style={styles.rowConBoton}>
                  <View style={styles.nombreInputContainer}>
                    <TextInput
                      style={styles.input}
                      value={manualFormData.nombre}
                      onChangeText={(t) =>
                        setManualFormData((prev) => ({
                          ...prev,
                          nombre: t,
                          // Un nombre nuevo invalida la categoría/ubicación ya
                          // sugeridas - se limpian de una vez para forzar una
                          // búsqueda fresca al salir del campo, en vez de
                          // quedarse pegadas con las del medicamento anterior.
                          categoria: '',
                          ubicacion: '',
                        }))
                      }
                      onBlur={() => sugerirCategoriaAlSalirDelNombre(true)}
                      placeholder="Ej: Paracetamol"
                    />
                  </View>
                  <TouchableOpacity
                    style={styles.aiButton}
                    onPress={() => consultarCategoriaPorTexto(manualFormData.nombre, true)}
                    disabled={consultandoCategoria}
                  >
                    {consultandoCategoria ? (
                      <ActivityIndicator size="small" color="#7C3AED" />
                    ) : (
                      <Sparkles size={20} color="#7C3AED" />
                    )}
                  </TouchableOpacity>
                </View>

                <Text style={styles.label}>Presentación</Text>
                <TextInput
                  style={styles.input}
                  value={manualFormData.presentacion}
                  onChangeText={(t) => setManualFormData({ ...manualFormData, presentacion: t })}
                  placeholder="Ej: Tabletas 500mg"
                />

                <Text style={styles.label}>Categoría</Text>
                <CategoriaPicker
                  value={manualFormData.categoria}
                  onChange={async (text) => {
                    setManualFormData((prev) => ({ ...prev, categoria: text }));
                    const ubicacion = await obtenerUbicacionDesdeCategoria(text);
                    if (ubicacion) {
                      setManualFormData((prev) => ({ ...prev, ubicacion }));
                    }
                  }}
                  placeholder="Seleccionar categoría"
                  showLabel={false}
                />

                <Text style={styles.label}>Cantidad *</Text>
                <TextInput
                  style={styles.input}
                  value={manualFormData.cantidad}
                  onChangeText={(t) => setManualFormData({ ...manualFormData, cantidad: t })}
                  keyboardType="numeric"
                  placeholder="Ej: 50"
                />

                <Text style={styles.label}>Fecha de vencimiento *</Text>
                <DatePickerInput
                  label=""
                  value={manualFormData.vencimiento}
                  onChange={(date) => setManualFormData({ ...manualFormData, vencimiento: date })}
                />
                {renderCoincidencias(coincidenciasManual, true)}

                <Text style={styles.label}>Ubicación</Text>
                <UbicacionPicker
                  value={manualFormData.ubicacion}
                  onChange={(v) => setManualFormData((prev) => ({ ...prev, ubicacion: v }))}
                  showLabel={false}
                />

                <Text style={styles.label}>Foto (opcional)</Text>
                <View style={styles.manualMediaButtonsRow}>
                  <TouchableOpacity
                    style={styles.imagePickerButton}
                    onPress={() => tomarFotoManual('camera')}
                  >
                    <CameraIcon size={20} color="#7C3AED" />
                    <Text style={styles.imagePickerText}>Cámara</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.imagePickerButton}
                    onPress={() => tomarFotoManual('gallery')}
                  >
                    <ImageIcon size={20} color="#7C3AED" />
                    <Text style={styles.imagePickerText}>Galería</Text>
                  </TouchableOpacity>
                </View>
                {manualImageUri && (
                  <View style={styles.manualPreviewContainer}>
                    <Image source={{ uri: manualImageUri }} style={styles.manualPreviewImage} />
                    <TouchableOpacity
                      style={styles.clearManualImage}
                      onPress={() => {
                        setManualImageUri(null);
                        setManualImageBase64(null);
                        manualImageBase64Ref.current = null;
                      }}
                    >
                      <X color="#DC2626" size={16} />
                    </TouchableOpacity>
                  </View>
                )}

                <TouchableOpacity style={styles.saveButton} onPress={saveManualMedicamento}>
                  <Text style={styles.saveButtonText}>Guardar Medicamento</Text>
                </TouchableOpacity>
              </View>
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F3F4F6' },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#F3F4F6',
    padding: 20,
  },
  loadingText: { marginTop: 10, fontSize: 14, color: '#6B7280' },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'white',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  title: { fontSize: 20, fontWeight: 'bold', color: '#1F2937', flex: 1, marginLeft: 10 },
  section: { backgroundColor: 'white', margin: 16, padding: 20, borderRadius: 16, elevation: 2 },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '600',
    color: '#374151',
    marginBottom: 20,
    textAlign: 'center',
  },
  cameraOptions: { flexDirection: 'row', justifyContent: 'space-around' },
  cameraOption: {
    alignItems: 'center',
    padding: 20,
    backgroundColor: '#F3F4F6',
    borderRadius: 12,
    width: '45%',
  },
  cameraOptionText: { marginTop: 12, color: '#4B5563', fontWeight: '500' },
  manualButton: {
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 12,
    padding: 14,
    alignItems: 'center',
    marginTop: 16,
  },
  manualButtonText: { color: '#4B5563', fontWeight: '600', fontSize: 16 },
  previewContainer: { margin: 16, position: 'relative' },
  previewImage: { width: '100%', height: 220, borderRadius: 16 },
  clearImage: {
    position: 'absolute',
    top: 12,
    right: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 20,
    padding: 8,
  },
  processingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 16,
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 1,
  },
  processingText: { color: 'white', fontSize: 16, fontWeight: '500', marginTop: 12 },
  cameraContainer: { flex: 1, backgroundColor: 'black' },
  cameraView: { flex: 1 },
  cameraClose: {
    position: 'absolute',
    top: 50,
    right: 20,
    zIndex: 10,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 20,
    padding: 8,
  },
  cameraOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    justifyContent: 'center',
    alignItems: 'center',
  },
  cameraFrame: {
    width: 260,
    height: 160,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.8)',
    borderRadius: 12,
    backgroundColor: 'transparent',
  },
  cameraHint: {
    color: 'white',
    fontSize: 14,
    marginTop: 12,
    backgroundColor: 'rgba(0,0,0,0.4)',
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 20,
  },
  cameraControls: { position: 'absolute', bottom: 48, left: 0, right: 0, alignItems: 'center' },
  captureButton: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: 'rgba(255,255,255,0.3)',
    borderWidth: 3,
    borderColor: 'white',
    justifyContent: 'center',
    alignItems: 'center',
  },
  captureButtonInner: { width: 54, height: 54, borderRadius: 27, backgroundColor: 'white' },
  formHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 20,
    backgroundColor: 'white',
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
  },
  backButton: { padding: 8 },
  formTitle: { fontSize: 18, fontWeight: 'bold', color: '#1F2937' },
  previewImageSmall: { width: '100%', height: 180, resizeMode: 'cover' },
  form: { padding: 20 },
  inputGroup: { marginBottom: 20 },
  avisoDuplicado: {
    backgroundColor: '#FEF3C7',
    borderColor: '#F59E0B',
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginBottom: 16,
  },
  avisoDuplicadoTitulo: { fontSize: 13, fontWeight: '700', color: '#92400E', marginBottom: 4 },
  avisoDuplicadoFila: { paddingVertical: 6, paddingHorizontal: 6, borderRadius: 6, marginBottom: 2 },
  avisoDuplicadoFilaElegida: { backgroundColor: '#FDE68A', borderWidth: 1, borderColor: '#D97706' },
  avisoDuplicadoExplica: { fontSize: 12, fontWeight: '700', color: '#78350F', marginTop: 6 },
  avisoGris: {
    backgroundColor: '#F3F4F6',
    borderColor: '#D1D5DB',
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    marginBottom: 16,
  },
  avisoGrisTexto: { fontSize: 12, color: '#6B7280' },
  avisoGrisBoton: { alignSelf: 'flex-start', marginTop: 6, paddingVertical: 4 },
  avisoGrisBotonTexto: { fontSize: 12, fontWeight: '700', color: '#7C3AED', textDecorationLine: 'underline' },
  avisoDuplicadoEtiqueta: { fontSize: 11, color: '#B45309', marginLeft: 12, fontStyle: 'italic' },
  avisoDuplicadoDetalle: { fontSize: 12, fontWeight: '700', color: '#92400E', marginLeft: 12 },
  avisoDuplicadoItem: { fontSize: 12, color: '#78350F', marginBottom: 2 },
  avisoDuplicadoPie: { fontSize: 11, color: '#92400E', marginTop: 4, fontStyle: 'italic' },
  label: { fontSize: 14, fontWeight: '600', color: '#374151', marginBottom: 5 },
  input: {
    backgroundColor: 'white',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    padding: 12,
    fontSize: 16,
    color: '#1F2937',
  },
  row: { flexDirection: 'row', marginBottom: 20 },
  rowConBoton: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  nombreInputContainer: { flex: 1 },
  aiButton: {
    backgroundColor: '#EDE9FE',
    padding: 12,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButton: {
    backgroundColor: '#7C3AED',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    borderRadius: 10,
    marginTop: 20,
    gap: 8,
  },
  saveButtonDisabled: { opacity: 0.7 },
  saveButtonText: { color: 'white', fontSize: 18, fontWeight: 'bold' },
  processingSubtext: { fontSize: 14, color: '#6B7280', marginTop: 5 },
  modalTitle: { fontSize: 18, fontWeight: 'bold', color: '#1F2937' },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContent: {
    backgroundColor: 'white',
    borderRadius: 24,
    width: '90%',
    maxHeight: '85%',
    overflow: 'hidden',
  },
  modalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 20,
    borderBottomWidth: 1,
    borderBottomColor: '#E5E7EB',
    backgroundColor: 'white', // ← fijo
  },
  modalBody: {
    padding: 20,
    maxHeight: '100%',
  },
  ultimoMedicamentoSection: { marginHorizontal: 16, marginVertical: 10 },
  ultimoMedicamentoTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#6B7280',
    marginBottom: 8,
    marginLeft: 4,
  },
  ultimoCard: { backgroundColor: 'white', borderRadius: 16, padding: 16, elevation: 2 },
  vigente: { borderLeftWidth: 4, borderLeftColor: '#22C55E' },
  porVencer: { borderLeftWidth: 4, borderLeftColor: '#EA580C' },
  vencido: { borderLeftWidth: 4, borderLeftColor: '#DC2626' },
  ultimoCardHeader: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 12 },
  ultimoInfo: { flex: 1 },
  ultimoNombre: { fontSize: 16, fontWeight: 'bold', color: '#1F2937', marginBottom: 2 },
  ultimoPresentation: { fontSize: 13, color: '#6B7280', marginBottom: 2 },
  ultimoCategory: { fontSize: 11, color: '#9CA3AF', marginBottom: 2 },
  ultimoUbicacion: { fontSize: 11, color: '#10B981', marginTop: 2 },
  ultimoUser: { fontSize: 10, color: '#7C3AED', marginTop: 4, fontStyle: 'italic' },
  ultimoImage: { width: 50, height: 50, borderRadius: 8, marginLeft: 12 },
  ultimoDetails: { marginTop: 4 },
  ultimoRow: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  ultimoLabel: { fontSize: 12, color: '#6B7280' },
  ultimoValue: { fontSize: 13, fontWeight: '500', color: '#1F2937' },
  ultimoStatus: { alignItems: 'flex-end', marginTop: 4 },
  ultimoBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12 },
  ultimoStatusText: { fontSize: 11, fontWeight: 'bold' },
  manualMediaButtonsRow: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 16,
  },
  imagePickerButton: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#F3F4F6',
    borderWidth: 1,
    borderColor: '#D1D5DB',
    borderRadius: 10,
    padding: 12,
    gap: 8,
  },
  imagePickerText: { color: '#7C3AED', fontWeight: '500', fontSize: 14 },
  manualPreviewContainer: { position: 'relative', marginBottom: 16, alignItems: 'center' },
  manualPreviewImage: { width: '100%', height: 150, borderRadius: 10 },
  clearManualImage: {
    position: 'absolute',
    top: 8,
    right: 8,
    backgroundColor: 'rgba(0,0,0,0.5)',
    borderRadius: 12,
    padding: 4,
  },
  audioControls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 20,
    gap: 10,
  },
  audioButtonRecord: {
    flex: 1,
    backgroundColor: '#DC2626',
    borderRadius: 30,
    paddingVertical: 10,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    minWidth: 80,
  },
  audioButtonStop: {
    flex: 1,
    backgroundColor: '#F59E0B',
    borderRadius: 30,
    paddingVertical: 10,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    minWidth: 80,
  },
  audioButtonSubir: {
    flex: 1,
    backgroundColor: '#3B82F6',
    borderRadius: 30,
    paddingVertical: 10,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    minWidth: 80,
  },
  audioButtonPlay: {
    flex: 1,
    backgroundColor: '#10B981',
    borderRadius: 30,
    paddingVertical: 10,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    minWidth: 80,
  },
  audioButtonProcesar: {
    flex: 1,
    backgroundColor: '#7C3AED',
    borderRadius: 30,
    paddingVertical: 10,
    alignItems: 'center',
    flexDirection: 'row',
    justifyContent: 'center',
    gap: 8,
    minWidth: 100,
  },
  audioButtonDisabled: { opacity: 0.5 },
  audioButtonText: { color: 'white', fontWeight: '600', fontSize: 12 },
  audioInfo: { fontSize: 12, color: '#10B981', textAlign: 'center', marginBottom: 16 },
});
