import { keyFingerprint, parsePairingUri } from '@nexus/core-engine';
import { useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowLeft, CheckCircle2, Link2, ShieldCheck, Wifi } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { nexusQueryKeys } from '../src/hooks/useNexusData';
import { pairWithDesktop, syncWithPeer } from '../src/services/lanSyncService';
import { useNexusStore } from '../src/store/useNexusStore';
import { theme } from '../src/theme';

export default function PairDeviceScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const engine = useNexusStore((s) => s.engine);

  // Expo Router automatically populates query params from nexus://pair?v=1&ip=...&port=...&tok=...
  const params = useLocalSearchParams<{
    v?: string;
    ip?: string;
    port?: string;
    id?: string;
    name?: string;
    ed?: string;
    x?: string;
    tok?: string;
  }>();

  const [ip, setIp] = useState(params.ip ?? '');
  const [port, setPort] = useState(params.port ?? '48192');
  const [pin, setPin] = useState(params.tok ?? '');
  const [pasteUri, setPasteUri] = useState('');
  const [expectedEd, setExpectedEd] = useState<string | undefined>(undefined);
  const [expectedX, setExpectedX] = useState<string | undefined>(undefined);
  const [desktopName, setDesktopName] = useState<string | undefined>(params.name);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (params.ip && params.port && params.tok && params.ed && params.x && params.id) {
      try {
        const reconstructed = `nexus://pair?v=${params.v ?? '1'}&ip=${encodeURIComponent(params.ip)}&port=${params.port}&id=${encodeURIComponent(params.id)}&name=${encodeURIComponent(params.name ?? 'NEXUS Windows')}&ed=${encodeURIComponent(params.ed)}&x=${encodeURIComponent(params.x)}&tok=${encodeURIComponent(params.tok)}`;
        const parsed = parsePairingUri(reconstructed);
        setIp(parsed.ip);
        setPort(String(parsed.port));
        setPin(parsed.token);
        setDesktopName(parsed.name);
        setExpectedEd(parsed.ed25519PubB64);
        setExpectedX(parsed.x25519PubB64);
      } catch {
        // Fallback to raw params
      }
    }
  }, [params.ed, params.id, params.ip, params.name, params.port, params.tok, params.v, params.x]);

  const handleApplyPastedUri = () => {
    setError(null);
    try {
      const parsed = parsePairingUri(pasteUri);
      setIp(parsed.ip);
      setPort(String(parsed.port));
      setPin(parsed.token);
      setDesktopName(parsed.name);
      setExpectedEd(parsed.ed25519PubB64);
      setExpectedX(parsed.x25519PubB64);
      setPasteUri('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid pairing URI');
    }
  };

  const handlePairAndSync = async () => {
    if (!engine) return;
    setBusy(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const portNum = Number(port) || 48192;
      const peer = await pairWithDesktop(
        {
          ip,
          port: portNum,
          token: pin,
          expectedEd25519PubB64: expectedEd,
          expectedX25519PubB64: expectedX,
        },
        engine,
      );
      const syncRes = await syncWithPeer(peer, engine);
      await queryClient.invalidateQueries({ queryKey: nexusQueryKeys.all });
      setSuccessMsg(
        `Paired with ${peer.name}! Initial sync complete: pushed ${syncRes.pushedCount}, pulled ${syncRes.pulledCount}.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.header}>
        <Pressable style={styles.backBtn} onPress={() => router.back()}>
          <ArrowLeft size={20} color={theme.textPrimary} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>Pair Windows Companion</Text>
          <Text style={styles.subtitle}>Encrypted local Wi-Fi sync · Zero cloud</Text>
        </View>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        {desktopName && expectedEd ? (
          <View style={styles.qrDetectedCard}>
            <View style={styles.rowGap}>
              <ShieldCheck size={18} color="#22C55E" />
              <Text style={styles.qrTitle}>QR Pairing Detected: {desktopName}</Text>
            </View>
            <Text style={styles.monoMeta}>
              {ip}:{port} · Key {keyFingerprint(expectedEd)}
            </Text>
            <Text style={styles.bodyText}>
              Tap Pair &amp; Sync Now below to verify keys and start encrypted LAN sync.
            </Text>
          </View>
        ) : (
          <View style={styles.card}>
            <View style={styles.rowGap}>
              <Wifi size={16} color={theme.accent} />
              <Text style={styles.cardTitle}>Manual IP:Port + 6-Digit PIN</Text>
            </View>
            <Text style={styles.bodyText}>
              On Windows NEXUS, open System → Devices &amp; Encrypted LAN Sync and click Pair New Device. Scan the QR with Samsung Camera or enter the values below.
            </Text>
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.label}>DESKTOP LAN IP</Text>
          <TextInput
            style={styles.input}
            value={ip}
            onChangeText={setIp}
            placeholder="e.g. 192.168.1.42"
            placeholderTextColor={theme.textSecondary}
            autoCapitalize="none"
            keyboardType="numbers-and-punctuation"
          />

          <Text style={styles.label}>PORT</Text>
          <TextInput
            style={styles.input}
            value={port}
            onChangeText={setPort}
            placeholder="48192"
            placeholderTextColor={theme.textSecondary}
            keyboardType="number-pad"
          />

          <Text style={styles.label}>6-DIGIT PAIRING PIN</Text>
          <TextInput
            style={[styles.input, styles.pinInput]}
            value={pin}
            onChangeText={setPin}
            placeholder="000000"
            placeholderTextColor={theme.textSecondary}
            keyboardType="number-pad"
            maxLength={6}
          />

          <Pressable
            style={[styles.primaryBtn, busy && styles.btnDisabled]}
            disabled={busy}
            onPress={() => void handlePairAndSync()}
          >
            {busy ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Text style={styles.primaryBtnText}>Pair &amp; Sync Now</Text>
            )}
          </Pressable>
        </View>

        <View style={styles.card}>
          <View style={styles.rowGap}>
            <Link2 size={15} color={theme.textSecondary} />
            <Text style={styles.label}>OR PASTE NEXUS://PAIR LINK</Text>
          </View>
          <TextInput
            style={styles.input}
            value={pasteUri}
            onChangeText={setPasteUri}
            placeholder="nexus://pair?v=1&ip=..."
            placeholderTextColor={theme.textSecondary}
            autoCapitalize="none"
          />
          <Pressable style={styles.secondaryBtn} onPress={handleApplyPastedUri}>
            <Text style={styles.secondaryBtnText}>Parse Pairing Link</Text>
          </Pressable>
        </View>

        {error && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        )}

        {successMsg && (
          <View style={styles.successBox}>
            <CheckCircle2 size={18} color="#22C55E" />
            <Text style={styles.successText}>{successMsg}</Text>
            <Pressable style={styles.secondaryBtn} onPress={() => router.replace('/(tabs)/system')}>
              <Text style={styles.secondaryBtnText}>Back to System</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.border,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: { color: theme.textPrimary, fontSize: 18, fontWeight: '700' },
  subtitle: { color: theme.textSecondary, fontSize: 12 },
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  card: {
    backgroundColor: theme.surface,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 12,
    padding: 14,
    gap: 10,
  },
  qrDetectedCard: {
    backgroundColor: 'rgba(34, 197, 94, 0.08)',
    borderWidth: 1,
    borderColor: 'rgba(34, 197, 94, 0.35)',
    borderRadius: 12,
    padding: 14,
    gap: 6,
  },
  qrTitle: { color: '#86EFAC', fontSize: 14, fontWeight: '700' },
  rowGap: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardTitle: { color: theme.textPrimary, fontSize: 14, fontWeight: '600' },
  bodyText: { color: theme.textSecondary, fontSize: 12.5, lineHeight: 18 },
  monoMeta: { color: theme.textPrimary, fontFamily: theme.monoFont, fontSize: 12 },
  label: {
    color: theme.textSecondary,
    fontFamily: theme.monoFont,
    fontSize: 10.5,
    letterSpacing: 0.8,
  },
  input: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: theme.textPrimary,
    fontSize: 14,
  },
  pinInput: {
    fontFamily: theme.monoFont,
    fontSize: 22,
    letterSpacing: 6,
    textAlign: 'center',
    fontWeight: '700',
  },
  primaryBtn: {
    backgroundColor: theme.accent,
    borderRadius: 10,
    paddingVertical: 13,
    alignItems: 'center',
    marginTop: 4,
  },
  btnDisabled: { opacity: 0.6 },
  primaryBtnText: { color: '#FFFFFF', fontWeight: '700', fontSize: 14.5 },
  secondaryBtn: {
    backgroundColor: theme.bg,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: 8,
    paddingVertical: 10,
    alignItems: 'center',
  },
  secondaryBtnText: { color: theme.textPrimary, fontWeight: '600', fontSize: 13 },
  errorBox: {
    backgroundColor: theme.dangerDim,
    borderRadius: 10,
    padding: 12,
  },
  errorText: { color: theme.danger, fontSize: 13, lineHeight: 18 },
  successBox: {
    backgroundColor: 'rgba(34, 197, 94, 0.1)',
    borderColor: 'rgba(34, 197, 94, 0.4)',
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
    gap: 10,
  },
  successText: { color: '#86EFAC', fontSize: 13, lineHeight: 19 },
});
