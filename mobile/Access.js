import React, { useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

const API = (process.env.EXPO_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/$/, '');

async function request(path, payload, token) {
  if (!__DEV__ && !API.startsWith('https://')) {
    throw new Error('Configure an HTTPS API address for this release.');
  }
  const response = await fetch(API + path, {
    credentials: 'omit',
    method: payload ? 'POST' : 'GET',
    headers: {
      'X-SkillBridge': 'mobile',
      ...(token && { Authorization: 'Bearer ' + token }),
      ...(payload && { 'Content-Type': 'application/json' }),
    },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const body = await response.json();
  if (!response.ok) {
    const detail = Array.isArray(body.detail) ? body.detail.map((issue) => issue.msg).join(' ') : body.detail;
    const error = new Error(detail || 'API request failed');
    error.status = response.status;
    throw error;
  }
  return body;
}

export default function Access({ Library }) {
  // Keep credentials out of persistent device storage.
  const [session, setSession] = useState(null);
  const [organization, setOrganization] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function signIn() {
    if (busy || !organization.trim() || !username.trim() || !password) return;
    Keyboard.dismiss();
    setBusy(true);
    setError('');
    try {
      const user = await request('/api/auth/login', { organization: organization.trim(), username: username.trim(), password });
      if (!user.token) throw new Error('The server did not issue a mobile session.');
      setPassword('');
      setSession(user);
    } catch (err) { setError(err.message); }
    finally { setBusy(false); }
  }
  async function authorized(path, payload) {
    try { return await request(path, payload, session.token); }
    catch (err) {
      if (err.status === 401) {
        setSession((current) => current === session ? null : current);
        setError('Your session ended. Please sign in again.');
      }
      throw err;
    }
  }
  async function logout() {
    setBusy(true);
    try { await authorized('/api/auth/logout', {}); }
    catch (err) { setError('Signed out on this phone. Server session revocation could not be confirmed.'); }
    finally { setSession(null); setBusy(false); }
  }
  if (session) return <Library user={session} get={authorized} post={authorized} logout={logout}/>;
  return <SafeAreaView style={styles.root}>
    <ScrollView contentContainerStyle={styles.body} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
      <Text style={styles.brand}>SKILLBRIDGE AR</Text>
      <Text style={styles.title}>Sign in to training</Text>
      <Text style={styles.hint}>Use your dashboard account. Accept a new invitation on the web first.</Text>
      {[
        ['Organization key', organization, setOrganization],
        ['Username', username, setUsername],
        ['Password', password, setPassword],
      ].map(([label, value, change], i) => <React.Fragment key={label}>
        <Text style={styles.label}>{label}</Text>
        <TextInput accessibilityLabel={label} style={styles.input} value={value} onChangeText={change}
          autoCorrect={false} autoCapitalize="none" editable={!busy} secureTextEntry={i === 2}
          autoComplete={['off', 'username', 'current-password'][i]} onSubmitEditing={i === 2 ? signIn : undefined}/>
      </React.Fragment>)}
      {error ? <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text> : null}
      <TouchableOpacity accessibilityRole="button" onPress={signIn} disabled={busy || !organization.trim() || !username.trim() || !password}
        style={[styles.button, (!organization.trim() || !username.trim() || !password) && { opacity: 0.6 }]}>
        {busy ? <ActivityIndicator color="white"/> : <Text style={styles.text}>Sign in</Text>}
      </TouchableOpacity>
    </ScrollView>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f4f6f8' },
  body: { flexGrow: 1, justifyContent: 'center', padding: 26, width: '100%', maxWidth: 520, alignSelf: 'center' },
  brand: { color: '#19645f', fontSize: 12, fontWeight: '800', letterSpacing: 2 },
  title: { color: '#142234', fontSize: 27, fontWeight: '700', marginVertical: 12 },
  hint: { color: '#47586b', lineHeight: 21, marginBottom: 14 },
  label: { color: '#203448', fontWeight: '600', marginTop: 16, marginBottom: 7 },
  input: { backgroundColor: 'white', color: '#142234', fontSize: 16, minHeight: 50, borderRadius: 7,
    borderColor: '#ccd6de', borderWidth: 1, paddingHorizontal: 12 },
  button: { backgroundColor: '#19645f', minHeight: 52, borderRadius: 7, alignItems: 'center', justifyContent: 'center', marginTop: 24 },
  text: { color: 'white', fontWeight: '700', fontSize: 16 },
  error: { color: '#97332c', marginTop: 12 },
});
