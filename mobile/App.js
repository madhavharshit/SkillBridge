import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Keyboard, Linking, ScrollView, StatusBar, StyleSheet,
  Text, TouchableOpacity, View,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { CameraView, useCameraPermissions } from 'expo-camera';

import Access from './Access';
import {
  LEGACY_QUESTION_ID,
  answers,
  asText,
  buildMobileArUrl,
  buildMobileProgressPayload,
  correctAnswer,
  createClientSaveId,
  parseQrAction,
} from './training';

const AR = (process.env.EXPO_PUBLIC_AR_URL || 'http://localhost:8080/ar/').replace(/\/$/, '') + '/';

function AppContent({ user, get, post, logout }) {
  const [view, setView] = useState('library'); // library | certificates
  const [history, setHistory] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [dashboard, setDashboard] = useState(null);
  const [procedures, setProcedures] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [checkingQuiz, setCheckingQuiz] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [step, setStep] = useState(0);
  const [checked, setChecked] = useState([]);
  const [quizAnswers, setQuizAnswers] = useState({});
  const [attempt, setAttempt] = useState(null);
  const [practiceMissedOnly, setPracticeMissedOnly] = useState(false);
  const [quiz, setQuiz] = useState('');
  const [quizDone, setQuizDone] = useState(false);
  const [earnedCert, setEarnedCert] = useState(null);
  const [scan, setScan] = useState(false);
  const [permission, requestPermission] = useCameraPermissions();
  const saveIdRef = useRef(createClientSaveId());

  const resetSaveId = () => { saveIdRef.current = createClientSaveId(); };
  const isCustomQuiz = selected?.assessment?.mode === 'procedure';
  const total = selected?.steps?.length || 0;
  const passed = isCustomQuiz
    ? Boolean(attempt?.passed)
    : (attempt ? Boolean(attempt.passed) : Boolean(quizDone && quiz === correctAnswer));
  const complete = total > 0 && checked.length === total && passed;

  const load = async () => {
    setLoading(true);
    try {
      const [library, records, certs, dash] = await Promise.all([
        get('/api/training/procedures'),
        get('/api/training/progress?mine=true'),
        get('/api/training/certificates?mine=true'),
        get('/api/training/dashboard'),
      ]);
      setProcedures(library);
      setHistory(records);
      setCertificates(certs);
      setDashboard(dash);
      setError('');
    }
    catch (err) { setError(`${err.message} · Check the configured API URL and network connection.`); }
    finally { setLoading(false); }
  };
  useEffect(() => { load(); }, []);

  const begin = (procedure) => {
    const saved = procedure.checkpoint;
    setSelected(procedure);
    setStep(saved?.step ?? 0);
    setChecked(saved?.reviewed ?? []);
    setQuizAnswers(saved?.quiz_answers || {});
    setAttempt(null);
    setPracticeMissedOnly(false);
    setQuiz(answers[saved?.answer] || '');
    setQuizDone(Boolean(saved?.answer));
    setEarnedCert(null);
    resetSaveId();
  };

  const markStep = () => {
    resetSaveId();
    setChecked((items) =>
      items.includes(step) ? items.filter((index) => index !== step) : [...items, step]);
  };

  const launchAR = () => {
    if (!__DEV__ && !AR.startsWith('https://')) {
      Alert.alert('AR unavailable', 'Configure a secure HTTPS AR address.');
      return;
    }
    const url = buildMobileArUrl(AR, selected, step, __DEV__);
    Linking.openURL(url).catch(() => Alert.alert('AR unavailable', 'Check the configured AR webpage URL.'));
  };

  const submitQuiz = async () => {
    if (!selected || checkingQuiz) return;
    const questions = selected.assessment?.questions || [];
    const payloadAnswers = isCustomQuiz
      ? quizAnswers
      : { [LEGACY_QUESTION_ID]: Object.keys(answers).find((k) => answers[k] === quiz) || '' };
    if (isCustomQuiz && questions.some((q) => !payloadAnswers[q.id])) {
      Alert.alert('Answer all questions', 'Select an answer for each question before checking.');
      return;
    }
    setCheckingQuiz(true);
    try {
      const graded = await post(`/api/training/procedures/${selected.id}/quiz/submit`, {
        expected_updated_at: selected.updated_at,
        answers: payloadAnswers,
      });
      setAttempt(graded);
      if (!isCustomQuiz) setQuizDone(true);
      if (graded.passed) setPracticeMissedOnly(false);
      resetSaveId();
    } catch (err) {
      Alert.alert('Could not grade answers', err.message);
    } finally {
      setCheckingQuiz(false);
    }
  };

  const saveProgress = async () => {
    if (!selected || saving || !total) return;
    Keyboard.dismiss();
    setSaving(true);
    try {
      const payload = buildMobileProgressPayload({
        procedure: selected,
        user,
        reviewed: checked,
        stepIndex: step,
        quizAnswers,
        attempt,
        legacyChoice: quiz,
        legacySubmitted: quizDone,
        clientSaveId: saveIdRef.current,
      });
      const saved = await post('/api/training/progress', payload);
      resetSaveId();
      if (saved.certificate) setEarnedCert(saved.certificate);
      load();
      Alert.alert(
        saved.completed ? 'Training completed' : 'Progress saved',
        `Record #${saved.id} · ${saved.trainee_name}\n${saved.completed_steps}/${saved.total_steps} steps · Score ${saved.quiz_score}%\n`
        + `${saved.completed ? 'Completed' : 'In progress (resume anytime)'}`
        + (saved.certificate ? `\nCertificate: ${saved.certificate.certificate_code}` : '')
      );
    } catch (err) {
      // Keep clientSaveId intact on transport failure so retrying stays idempotent.
      Alert.alert('Could not save', `${err.message}\nTap Save again to retry safely without duplicating records.`);
    }
    finally { setSaving(false); }
  };

  const openScanner = async () => {
    if (!permission?.granted) {
      const result = await requestPermission();
      if (!result.granted) {
        Alert.alert('Camera permission needed', 'Allow camera access in device settings to scan a station QR code.');
        return;
      }
    }
    setScan(true);
  };

  const handleQr = ({ data }) => {
    setScan(false);
    const parsed = parseQrAction(data);
    if (parsed.type === 'procedure') {
      const match = procedures.find((p) => p.id === parsed.procedureId);
      if (match) {
        begin(match);
      } else {
        Alert.alert('Procedure not available', `Approved SOP ${parsed.procedureId} was not found in your organization library.`);
      }
      return;
    }
    if (parsed.type === 'url') {
      Linking.openURL(parsed.url).catch(() => Alert.alert('Could not open link', parsed.url));
      return;
    }
    Alert.alert('QR detected', parsed.text);
  };

  if (scan) return <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
    <View style={styles.scanHeader}>
      <TouchableOpacity accessibilityRole="button" onPress={() => setScan(false)} style={styles.backButton}>
        <Text style={styles.backText}>‹  Back</Text>
      </TouchableOpacity>
      <Text style={styles.scanTitle}>Scan station QR</Text>
      <View style={styles.headerSpacer}/>
    </View>
    <View style={styles.cameraWrap}>
      <CameraView style={StyleSheet.absoluteFill} facing="back" barcodeScannerSettings={{ barcodeTypes: ['qr'] }} onBarcodeScanned={handleQr}/>
      <View style={styles.scanFrame}/>
      <Text style={styles.scanHint}>Align the station QR code inside the frame</Text>
    </View>
  </SafeAreaView>;

  const questions = selected?.assessment?.questions || [];
  const missedSet = new Set((attempt?.missed_concepts || []).map((m) => m.question_id));
  const visibleQuestions = practiceMissedOnly && missedSet.size > 0
    ? questions.filter((q) => missedSet.has(q.id))
    : questions;
  const resultMap = new Map((attempt?.results || []).map((r) => [r.question_id, r]));

  return <SafeAreaView style={styles.root} edges={['top', 'left', 'right']}>
    <StatusBar barStyle="dark-content" backgroundColor={colors.paper}/>
    <ScrollView contentContainerStyle={styles.container} automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled">
      <View style={styles.header}>
        <View style={styles.brandRow}>
          <View style={styles.brandMark}><View/><View/><View/></View>
          <View>
            <Text style={styles.kicker}>INDUSTRIAL KNOWLEDGE</Text>
            <Text style={styles.title}>SkillBridge</Text>
          </View>
        </View>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel="Scan station QR code" style={styles.scanButton} onPress={openScanner}>
          <Text style={styles.scanIcon}>⌗</Text>
          <Text style={styles.scanButtonText}>Scan QR</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.account}>
        <Text style={[styles.saveHint, { flex: 1 }]}>{user.name} · {user.username} · {user.role}</Text>
        <TouchableOpacity accessibilityRole="button" disabled={saving} style={styles.backButton} onPress={logout}>
          <Text style={styles.backText}>Sign out</Text>
        </TouchableOpacity>
      </View>

      {!selected ? <>
        <View style={styles.tabRow}>
          <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: view === 'library' }}
            style={[styles.tabBtn, view === 'library' && styles.tabBtnActive]} onPress={() => setView('library')}>
            <Text style={[styles.tabText, view === 'library' && styles.tabTextActive]}>Procedures ({procedures.length})</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="tab" accessibilityState={{ selected: view === 'certificates' }}
            style={[styles.tabBtn, view === 'certificates' && styles.tabBtnActive]} onPress={() => setView('certificates')}>
            <Text style={[styles.tabText, view === 'certificates' && styles.tabTextActive]}>Certificates ({certificates.length})</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.stats}>
          <View style={styles.stat}>
            <Text style={styles.statNum}>{loading ? '—' : procedures.length}</Text>
            <Text style={styles.statLabel}>Approved SOPs</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statNum}>{loading ? '—' : (dashboard?.active_certificates ?? 0)}</Text>
            <Text style={styles.statLabel}>Active certs</Text>
          </View>
          <View style={styles.stat}>
            <Text style={[styles.statNum, (dashboard?.retraining_needed || 0) > 0 && { color: '#9c6618' }]}>
              {loading ? '—' : (dashboard?.retraining_needed ?? 0)}
            </Text>
            <Text style={styles.statLabel}>Retraining</Text>
          </View>
        </View>

        {error ? <View style={styles.error}>
          <Text style={styles.errorTitle}>Could not load training</Text>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity accessibilityRole="button" onPress={load} style={styles.retry}>
            <Text style={styles.retryText}>Try again</Text>
          </TouchableOpacity>
        </View> : null}

        {view === 'library' ? <>
          <View style={styles.sectionHead}>
            <View>
              <Text style={styles.sectionTitle}>Approved procedures</Text>
              <Text style={styles.sectionHint}>Choose a procedure to learn, practice or resume</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" onPress={load} style={styles.refresh}>
              <Text style={styles.refreshText}>Refresh</Text>
            </TouchableOpacity>
          </View>

          {loading ? <View style={styles.loading}>
            <ActivityIndicator color={colors.teal} size="small"/>
            <Text style={styles.loadingText}>Loading approved procedures…</Text>
          </View> : procedures.length ? procedures.map((procedure) => (
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={`Open ${asText(procedure.title)}`}
              style={styles.listCard} key={procedure.id} onPress={() => begin(procedure)}>
              <View style={styles.listIcon}><Text style={styles.listIconText}>SOP</Text></View>
              <View style={styles.listBody}>
                <View style={styles.listMeta}>
                  <Text style={styles.approvedTag}>APPROVED</Text>
                  <Text style={styles.sopId}>SOP {procedure.id}</Text>
                  {procedure.completion?.needs_retraining && <Text style={styles.retrainTag}>NEW REVISION</Text>}
                  {procedure.completion?.completed_current_revision && <Text style={styles.certTag}>CERTIFIED</Text>}
                </View>
                <Text style={styles.listTitle}>{asText(procedure.title)}</Text>
                <Text style={styles.meta}>
                  {Array.isArray(procedure.steps) ? procedure.steps.length : 0} steps
                  {procedure.assessment?.mode === 'procedure' ? ` · ${procedure.assessment.question_count}q quiz (≥${procedure.assessment.pass_score}%)` : ' · Escalation check'}
                  {procedure.checkpoint ? ` · Resume step ${procedure.checkpoint.step + 1}` : ''}
                </Text>
                {asText(procedure.description) ? <Text style={styles.body} numberOfLines={2}>{asText(procedure.description)}</Text> : null}
              </View>
              <Text style={styles.chevron}>›</Text>
            </TouchableOpacity>
          )) : !error ? <View style={styles.empty}>
            <Text style={styles.emptyGlyph}>✓</Text>
            <Text style={styles.emptyTitle}>No published procedures yet</Text>
            <Text style={styles.body}>Once a source is reviewed and approved in the dashboard, its training steps will appear here.</Text>
          </View> : null}

          {history.length > 0 && <View style={styles.trainee}>
            <Text style={styles.sectionTitle}>My latest saves</Text>
            {history.slice(0, 8).map((row) => (
              <Text style={styles.saveHint} key={row.id}>
                #{row.id} · SOP {row.procedure_id} · {row.completed_steps}/{row.total_steps} · {row.quiz_score}% · {row.completed ? 'Completed' : 'In progress'}
                {row.certificate_code ? ` · ${row.certificate_code}` : ''}
              </Text>
            ))}
          </View>}
        </> : <>
          <View style={styles.sectionHead}>
            <View>
              <Text style={styles.sectionTitle}>Completion certificates</Text>
              <Text style={styles.sectionHint}>Server-verified records tied to each approved SOP revision</Text>
            </View>
            <TouchableOpacity accessibilityRole="button" onPress={load} style={styles.refresh}>
              <Text style={styles.refreshText}>Refresh</Text>
            </TouchableOpacity>
          </View>
          {certificates.length ? certificates.map((cert) => (
            <View style={styles.certCard} key={cert.certificate_code}>
              <View style={styles.listMeta}>
                <Text style={[
                  styles.approvedTag,
                  cert.effective_status === 'revoked' && styles.revokedTag,
                  cert.effective_status === 'superseded' && styles.retrainTag,
                ]}>{String(cert.effective_status || '').toUpperCase()}</Text>
                <Text style={styles.certCode}>{cert.certificate_code}</Text>
              </View>
              <Text style={styles.listTitle}>{cert.procedure_title}</Text>
              <Text style={styles.meta}>SOP {cert.procedure_id} · Score {cert.score}% (pass ≥ {cert.pass_score}%)</Text>
              {!cert.revision_current && cert.effective_status !== 'revoked' && (
                <Text style={styles.retrainNote}>Superseded — a newer approved revision is available for retraining.</Text>
              )}
              {cert.effective_status === 'revoked' && (
                <Text style={styles.errorText}>Revoked: {cert.revoked_reason}</Text>
              )}
              <Text style={styles.certDisclaimer}>{cert.disclaimer}</Text>
            </View>
          )) : <View style={styles.empty}>
            <Text style={styles.emptyGlyph}>★</Text>
            <Text style={styles.emptyTitle}>No completion records yet</Text>
            <Text style={styles.body}>Review every step and pass the knowledge check on an approved procedure to earn a completion record.</Text>
          </View>}
        </>}

        <View style={styles.footer}>
          <Text style={styles.footerBrand}>SKILLBRIDGE AR</Text>
          <Text style={styles.footerText}>Use current site procedures and safety requirements.</Text>
        </View>
      </> : <>
        <TouchableOpacity accessibilityRole="button" disabled={saving} onPress={() => setSelected(null)} style={styles.backButton}>
          <Text style={styles.backText}>‹  Training library</Text>
        </TouchableOpacity>

        <View style={styles.trainingHeader}>
          <View style={styles.listMeta}>
            <Text style={styles.approvedTag}>EXPERT-APPROVED</Text>
            <Text style={styles.sopId}>SOP {selected.id}</Text>
            {selected.completion?.needs_retraining && <Text style={styles.retrainTag}>RETRAINING NEEDED</Text>}
          </View>
          <Text style={styles.procTitle}>{asText(selected.title)}</Text>
          <Text style={styles.body}>{asText(selected.description)}</Text>
        </View>

        {earnedCert && <View style={styles.certBanner} accessibilityLiveRegion="polite">
          <Text style={styles.certBannerTitle}>Completion record issued · {earnedCert.certificate_code}</Text>
          <Text style={styles.certBannerText}>Score {earnedCert.score}% · View anytime under Certificates.</Text>
        </View>}

        <View style={styles.progressCard}>
          <View style={styles.progressTop}>
            <Text style={styles.progressLabel}>YOUR PROGRESS</Text>
            <Text style={styles.progressValue}>{checked.length} / {total} steps</Text>
          </View>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${total ? (checked.length / total) * 100 : 0}%` }]}/>
          </View>
        </View>

        {Array.isArray(selected.tools) && selected.tools.length > 0 && <View style={styles.infoCard}>
          <Text style={styles.cardLabel}>REQUIRED TOOLS</Text>
          <Text style={styles.toolText}>{selected.tools.map(asText).filter(Boolean).join('  ·  ')}</Text>
        </View>}

        {Array.isArray(selected.warnings) && selected.warnings.length > 0 && <View style={styles.warningCard}>
          <Text style={styles.warningHeading}>SAFETY NOTES</Text>
          {selected.warnings.map((warning, index) => <Text style={styles.warningText} key={index}>•  {asText(warning)}</Text>)}
          <Text style={styles.warningFoot}>If conditions differ, pause and check with an expert.</Text>
        </View>}

        <View style={styles.stepCard}>
          <View style={styles.stepHead}>
            <Text style={styles.stepCount}>STEP {total ? step + 1 : 0} / {total}</Text>
            <Text style={styles.stepPosition}>{total ? `${Math.round(((step + 1) / total) * 100)}%` : ''}</Text>
          </View>
          <View style={styles.stepDivider}/>
          <Text style={styles.stepText}>
            {asText(selected.steps?.[step]?.instruction) || 'No step available. Return to the review studio for procedure updates.'}
          </Text>
          {selected.steps?.[step]?.source_ref || selected.steps?.[step]?.timestamp ? (
            <Text style={styles.meta}>
              Source: {asText(selected.steps?.[step]?.source_ref) || 'Procedure reference'}
              {selected.steps?.[step]?.timestamp ? ` · ${asText(selected.steps[step].timestamp)}` : ''}
            </Text>
          ) : null}
          <TouchableOpacity accessibilityRole="checkbox" accessibilityState={{ checked: checked.includes(step) }}
            style={styles.checkRow} onPress={markStep}>
            <View style={[styles.checkbox, checked.includes(step) && styles.checkboxOn]}>
              <Text style={styles.checkboxTick}>{checked.includes(step) ? '✓' : ''}</Text>
            </View>
            <Text style={styles.checkText}>I have reviewed this step</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.stepButtons}>
          <TouchableOpacity accessibilityRole="button" disabled={step === 0}
            style={[styles.secondary, step === 0 && styles.disabled]} onPress={() => setStep(step - 1)}>
            <Text style={styles.secondaryText}>Previous</Text>
          </TouchableOpacity>
          <TouchableOpacity accessibilityRole="button" disabled={step >= total - 1}
            style={[styles.primary, step >= total - 1 && styles.disabled]} onPress={() => setStep(step + 1)}>
            <Text style={styles.primaryText}>Next step  →</Text>
          </TouchableOpacity>
        </View>

        <TouchableOpacity accessibilityRole="button" style={styles.arButton} onPress={launchAR}>
          <View style={styles.arIcon}><Text style={styles.arIconText}>◎</Text></View>
          <View style={styles.arCopy}>
            <Text style={styles.arTitle}>Open AR · {asText(selected.ar_config?.target_name) || 'Station target'}</Text>
            <Text style={styles.arHint} numberOfLines={2}>
              {asText(selected.ar_config?.placement_hint) || 'View this instruction in the configured AR experience'}
            </Text>
          </View>
          <Text style={styles.arArrow}>↗</Text>
        </TouchableOpacity>

        <View style={styles.quizCard}>
          <Text style={styles.cardLabel}>
            {isCustomQuiz ? `KNOWLEDGE ASSESSMENT · PASS ≥ ${selected.assessment.pass_score}%` : 'KNOWLEDGE CHECK'}
          </Text>

          {attempt && <View style={attempt.passed ? styles.correct : styles.incorrect} accessibilityLiveRegion="polite">
            <Text style={styles.feedbackTitle}>
              {attempt.passed ? `Passed · ${attempt.score}% (${attempt.correct_count}/${attempt.total_questions})`
                : `Score ${attempt.score}% (need ${attempt.pass_score}%)`}
            </Text>
            <Text style={styles.feedbackText}>{attempt.practice_recommendation}</Text>
          </View>}

          {attempt?.missed_concepts?.length > 0 && <View style={styles.practiceBox}>
            <View style={styles.practiceHead}>
              <Text style={styles.practiceTitle}>Missed concepts ({attempt.missed_concepts.length})</Text>
              {isCustomQuiz && <TouchableOpacity accessibilityRole="button" onPress={() => setPracticeMissedOnly((v) => !v)}>
                <Text style={styles.refreshText}>{practiceMissedOnly ? 'Show all' : 'Practice missed'}</Text>
              </TouchableOpacity>}
            </View>
            {attempt.missed_concepts.map((m) => (
              <View style={styles.practiceRow} key={m.question_id}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.practiceConcept}>{m.concept}</Text>
                  <Text style={styles.saveHint}>{m.remediation_tip}</Text>
                </View>
                {typeof m.step_index === 'number' && (
                  <TouchableOpacity accessibilityRole="button" style={styles.jumpBtn} onPress={() => setStep(m.step_index)}>
                    <Text style={styles.refreshText}>Step {m.step_index + 1} →</Text>
                  </TouchableOpacity>
                )}
              </View>
            ))}
          </View>}

          {isCustomQuiz ? <>
            {visibleQuestions.map((q) => {
              const res = resultMap.get(q.id);
              const qNumber = questions.findIndex((item) => item.id === q.id) + 1;
              return <View style={styles.questionBlock} key={q.id}>
                <Text style={styles.quizQuestion}>Q{qNumber}. {q.prompt}</Text>
                {q.options.map((opt) => (
                  <TouchableOpacity accessibilityRole="radio" accessibilityState={{ selected: quizAnswers[q.id] === opt.id }}
                    key={opt.id} style={[styles.option, quizAnswers[q.id] === opt.id && styles.optionSelected]}
                    onPress={() => {
                      resetSaveId();
                      setQuizAnswers((prev) => ({ ...prev, [q.id]: opt.id }));
                      setAttempt(null);
                    }}>
                    <View style={styles.radio}>{quizAnswers[q.id] === opt.id ? <View style={styles.radioDot}/> : null}</View>
                    <Text style={styles.optionText}>{opt.text}</Text>
                  </TouchableOpacity>
                ))}
                {res && <View style={res.correct ? styles.correct : styles.incorrect}>
                  <Text style={styles.feedbackText}>{res.correct ? 'Correct — ' : 'Review — '}{res.explanation}</Text>
                </View>}
              </View>;
            })}
            <TouchableOpacity accessibilityRole="button" disabled={checkingQuiz || questions.some((q) => !quizAnswers[q.id])}
              style={[styles.checkAnswer, (checkingQuiz || questions.some((q) => !quizAnswers[q.id])) && styles.disabled]}
              onPress={submitQuiz}>
              {checkingQuiz ? <ActivityIndicator color={colors.teal} size="small"/>
                : <Text style={styles.checkAnswerText}>{attempt ? 'Re-submit full check' : 'Submit answers'}</Text>}
            </TouchableOpacity>
          </> : <>
            <Text style={styles.quizQuestion}>If an instruction is unclear or conditions differ, what should you do?</Text>
            {Object.values(answers).map((option) => (
              <TouchableOpacity accessibilityRole="radio" accessibilityState={{ selected: quiz === option }}
                key={option} style={[styles.option, quiz === option && styles.optionSelected]}
                onPress={() => { resetSaveId(); setQuiz(option); setQuizDone(false); setAttempt(null); }}>
                <View style={styles.radio}>{quiz === option ? <View style={styles.radioDot}/> : null}</View>
                <Text style={styles.optionText}>{option}</Text>
              </TouchableOpacity>
            ))}
            {quizDone && !attempt ? (
              <View style={passed ? styles.correct : styles.incorrect}>
                <Text style={styles.feedbackText}>{passed ? 'Correct. Follow the site escalation process.' : 'Review the procedure and consult an expert when uncertain.'}</Text>
              </View>
            ) : null}
            <TouchableOpacity accessibilityRole="button" disabled={!quiz || checkingQuiz}
              style={[styles.checkAnswer, (!quiz || checkingQuiz) && styles.disabled]} onPress={submitQuiz}>
              {checkingQuiz ? <ActivityIndicator color={colors.teal} size="small"/>
                : <Text style={styles.checkAnswerText}>Check answer</Text>}
            </TouchableOpacity>
          </>}
        </View>

        <View style={styles.trainee}>
          <Text style={styles.saveHint}>Saving as {user.username} · visible to your reviewers</Text>
          <Text accessibilityLiveRegion="polite" style={styles.saveHint}>{complete
            ? 'Ready to save as completed and issue a completion record.'
            : 'Saving records partial progress for cross-device resume. Review every step and pass the check to complete training.'}</Text>
        </View>

        <TouchableOpacity accessibilityRole="button" disabled={saving || !total}
          style={[styles.saveButton, (saving || !total) && styles.disabled]} onPress={saveProgress}>
          {saving ? <ActivityIndicator color="#fff"/> : <Text style={styles.primaryText}>Save training progress</Text>}
        </TouchableOpacity>
      </>}
    </ScrollView>
  </SafeAreaView>;
}

const colors = { paper: '#f4f6f8', ink: '#202c3b', muted: '#798698', teal: '#247d78', line: '#e4e9ee' };
const styles = StyleSheet.create({
  trainee: { marginTop: 16, gap: 8 },
  account: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 48 },
  saveHint: { fontSize: 12, lineHeight: 18, color: '#52687c' },
  root: { flex: 1, backgroundColor: colors.paper }, container: { paddingHorizontal: 18, paddingTop: 8, paddingBottom: 34 },
  header: { minHeight: 56, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 },
  brandRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  brandMark: { width: 30, height: 30, borderWidth: 1, borderColor: '#bed2cf', borderRadius: 7, alignItems: 'flex-end', justifyContent: 'center', flexDirection: 'row', gap: 3, padding: 6 },
  kicker: { fontSize: 9, letterSpacing: 1.1, fontWeight: '700', color: '#81909d' },
  title: { fontSize: 18, fontWeight: '800', color: '#182b3d', marginTop: 2 },
  scanButton: { minHeight: 44, borderRadius: 6, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#e8f2f1', borderWidth: 1, borderColor: '#dceae8' },
  scanIcon: { fontSize: 17, color: '#347d77' }, scanButtonText: { fontSize: 11, fontWeight: '700', color: '#286c67' },
  tabRow: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  tabBtn: { flex: 1, minHeight: 44, borderRadius: 6, backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  tabBtnActive: { backgroundColor: '#142234', borderColor: '#142234' },
  tabText: { fontSize: 12, fontWeight: '700', color: '#3e5367' },
  tabTextActive: { color: '#fff' },
  stats: { flexDirection: 'row', gap: 8, marginBottom: 13 },
  stat: { flex: 1, minHeight: 72, justifyContent: 'center', backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, paddingHorizontal: 10, paddingVertical: 9 },
  statNum: { fontSize: 21, fontWeight: '800', color: '#203448' },
  statLabel: { fontSize: 10, lineHeight: 13, color: '#798795', marginTop: 4 },
  sectionHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, marginBottom: 9 },
  sectionTitle: { fontSize: 15, fontWeight: '800', color: '#26384a' },
  sectionHint: { fontSize: 11, color: '#6f7e8d', marginTop: 3 },
  refresh: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 9 },
  refreshText: { fontSize: 11, fontWeight: '700', color: '#247d78' },
  listCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, padding: 13, marginBottom: 9, flexDirection: 'row', gap: 10, alignItems: 'center' },
  listIcon: { width: 40, height: 40, borderRadius: 5, backgroundColor: '#f0f5f4', alignItems: 'center', justifyContent: 'center' },
  listIconText: { fontSize: 10, letterSpacing: 0.3, fontWeight: '900', color: '#437d77' },
  listBody: { flex: 1, minWidth: 0 },
  listMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
  approvedTag: { fontSize: 9, fontWeight: '800', letterSpacing: 0.35, color: '#397655', backgroundColor: '#edf6ef', paddingHorizontal: 6, paddingVertical: 3, overflow: 'hidden', borderRadius: 3 },
  retrainTag: { fontSize: 9, fontWeight: '800', color: '#94661d', backgroundColor: '#fbf4e6', paddingHorizontal: 6, paddingVertical: 3, overflow: 'hidden', borderRadius: 3 },
  revokedTag: { color: '#9c3e39', backgroundColor: '#fceeed' },
  certTag: { fontSize: 9, fontWeight: '800', color: '#1b645e', backgroundColor: '#e7f4f2', paddingHorizontal: 6, paddingVertical: 3, overflow: 'hidden', borderRadius: 3 },
  sopId: { fontSize: 10, color: '#7a8794' },
  listTitle: { fontSize: 14, lineHeight: 19, fontWeight: '800', color: '#233649', marginTop: 6 },
  meta: { fontSize: 11, lineHeight: 15, color: '#6b7a89', marginTop: 4 },
  body: { fontSize: 12, lineHeight: 18, color: '#5c6d7e', marginTop: 5 },
  chevron: { fontSize: 24, color: '#7da6a0', paddingLeft: 3 },
  certCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, padding: 14, marginBottom: 10 },
  certCode: { fontSize: 11, fontWeight: '800', color: '#1e635e' },
  retrainNote: { fontSize: 11, color: '#94661d', fontWeight: '600', marginTop: 6 },
  certDisclaimer: { fontSize: 10, lineHeight: 15, color: '#738291', marginTop: 8, borderTopWidth: 1, borderTopColor: colors.line, paddingTop: 7 },
  certBanner: { backgroundColor: '#edf7f1', borderWidth: 1, borderColor: '#c5e2d0', borderRadius: 6, padding: 12, marginBottom: 10 },
  certBannerTitle: { fontSize: 12, fontWeight: '800', color: '#255d3e' },
  certBannerText: { fontSize: 11, color: '#396f51', marginTop: 3 },
  loading: { minHeight: 105, backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, alignItems: 'center', justifyContent: 'center', gap: 8 },
  loadingText: { fontSize: 11, color: '#758492' },
  empty: { padding: 20, backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, alignItems: 'center' },
  emptyGlyph: { width: 32, height: 32, borderRadius: 16, backgroundColor: '#eff5f3', textAlign: 'center', textAlignVertical: 'center', color: '#56877a', fontWeight: '800', overflow: 'hidden', paddingTop: 6 },
  emptyTitle: { fontSize: 13, fontWeight: '800', color: '#34475a', marginTop: 9 },
  footer: { borderTopWidth: 1, borderTopColor: colors.line, marginTop: 21, paddingTop: 12 },
  footerBrand: { fontSize: 9, letterSpacing: 1, fontWeight: '800', color: '#81909d' },
  footerText: { fontSize: 10, color: '#7e8c99', marginTop: 4 },
  backButton: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start', paddingRight: 14 },
  backText: { color: '#247d78', fontSize: 13, fontWeight: '700' },
  trainingHeader: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, padding: 14, marginBottom: 9 },
  procTitle: { color: '#203448', fontSize: 19, lineHeight: 25, fontWeight: '800', marginTop: 8 },
  progressCard: { borderWidth: 1, borderColor: colors.line, backgroundColor: '#fff', padding: 12, borderRadius: 6, marginBottom: 9 },
  progressTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  progressLabel: { fontSize: 9, letterSpacing: 0.7, color: '#7e8c99', fontWeight: '800' },
  progressValue: { fontSize: 11, color: '#396f6a', fontWeight: '700' },
  progressTrack: { height: 5, backgroundColor: '#edf1f1', borderRadius: 3, overflow: 'hidden', marginTop: 9 },
  progressFill: { height: 5, borderRadius: 3, backgroundColor: colors.teal },
  infoCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, padding: 12, marginBottom: 8 },
  cardLabel: { color: '#6b7a89', letterSpacing: 0.65, fontSize: 10, fontWeight: '800' },
  toolText: { fontSize: 12, lineHeight: 18, color: '#455769', marginTop: 7 },
  warningCard: { backgroundColor: '#fffaf1', borderWidth: 1, borderColor: '#eee3cb', borderRadius: 6, padding: 12, marginBottom: 9 },
  warningHeading: { fontSize: 10, letterSpacing: 0.7, fontWeight: '900', color: '#97743d', marginBottom: 6 },
  warningText: { color: '#6d552f', fontSize: 12, lineHeight: 18, marginTop: 3 },
  warningFoot: { color: '#8f7b53', fontSize: 10, lineHeight: 15, borderTopWidth: 1, borderTopColor: '#eee6d6', paddingTop: 8, marginTop: 7 },
  stepCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#dfe7e9', borderRadius: 7, padding: 15, marginTop: 2 },
  stepHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  stepCount: { fontSize: 11, letterSpacing: 0.7, fontWeight: '900', color: '#247d78' },
  stepPosition: { fontSize: 10, color: '#7c8a96' },
  stepDivider: { height: 1, backgroundColor: '#edf0f2', marginTop: 11 },
  stepText: { fontSize: 17, lineHeight: 25, fontWeight: '700', color: '#203448', marginTop: 13 },
  checkRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 12, borderTopWidth: 1, borderTopColor: '#edf0f2', paddingTop: 10 },
  checkbox: { width: 22, height: 22, borderWidth: 1.5, borderColor: '#9eb0ba', borderRadius: 4, alignItems: 'center', justifyContent: 'center' },
  checkboxOn: { backgroundColor: colors.teal, borderColor: colors.teal },
  checkboxTick: { color: '#fff', fontSize: 14, fontWeight: '900' },
  checkText: { fontSize: 13, color: '#3b4e61', fontWeight: '600' },
  stepButtons: { flexDirection: 'row', gap: 8, marginTop: 9 },
  primary: { flex: 1, minHeight: 48, backgroundColor: colors.teal, paddingHorizontal: 12, borderRadius: 6, alignItems: 'center', justifyContent: 'center' },
  primaryText: { color: '#fff', fontWeight: '800', fontSize: 13 },
  secondary: { flex: 1, minHeight: 48, borderWidth: 1, borderColor: '#d0d9de', paddingHorizontal: 12, borderRadius: 6, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff' },
  secondaryText: { color: '#34475a', fontWeight: '800', fontSize: 13 },
  disabled: { opacity: 0.45 },
  arButton: { minHeight: 66, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, marginTop: 10, backgroundColor: '#142234', borderRadius: 6 },
  arIcon: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 5, backgroundColor: '#244153' },
  arIconText: { fontSize: 20, color: '#acd0c7' },
  arCopy: { flex: 1 },
  arTitle: { fontSize: 12, color: '#f2f6f6', fontWeight: '800' },
  arHint: { fontSize: 10, lineHeight: 14, color: '#b4c4cc', marginTop: 3 },
  arArrow: { fontSize: 16, color: '#b5cec8', paddingHorizontal: 4 },
  quizCard: { backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line, borderRadius: 6, padding: 14, marginTop: 11 },
  questionBlock: { borderTopWidth: 1, borderTopColor: '#edf1f3', paddingTop: 10, marginTop: 10 },
  quizQuestion: { fontSize: 13, lineHeight: 19, fontWeight: '700', color: '#273a4e', marginTop: 4, marginBottom: 6 },
  option: { minHeight: 46, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: '#e2e8ec', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 5, marginTop: 6 },
  optionSelected: { borderColor: '#69a8a1', backgroundColor: '#f3f8f7' },
  radio: { width: 18, height: 18, borderRadius: 9, borderWidth: 1.5, borderColor: '#8d9da9', alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.teal },
  optionText: { flex: 1, fontSize: 12, lineHeight: 17, color: '#394c60' },
  checkAnswer: { minHeight: 46, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#b7d4d0', backgroundColor: '#f3f9f8', borderRadius: 5, marginTop: 12 },
  checkAnswerText: { color: '#1b645f', fontWeight: '800', fontSize: 12 },
  correct: { padding: 10, backgroundColor: '#eff7f0', borderRadius: 5, marginTop: 8, borderWidth: 1, borderColor: '#d0e6d5' },
  incorrect: { padding: 10, backgroundColor: '#fff7eb', borderRadius: 5, marginTop: 8, borderWidth: 1, borderColor: '#eed8b6' },
  feedbackTitle: { fontSize: 12, fontWeight: '800', color: '#203448', marginBottom: 3 },
  feedbackText: { fontSize: 11, lineHeight: 16, color: '#44586a' },
  practiceBox: { backgroundColor: '#f5faf9', borderWidth: 1, borderColor: '#d5e5e3', borderRadius: 6, padding: 10, marginTop: 9 },
  practiceHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  practiceTitle: { fontSize: 11, fontWeight: '800', color: '#1c4f4b' },
  practiceRow: { flexDirection: 'row', alignItems: 'center', gap: 8, borderTopWidth: 1, borderTopColor: '#e0ecea', paddingTop: 7, marginTop: 5 },
  practiceConcept: { fontSize: 12, fontWeight: '700', color: '#203448' },
  jumpBtn: { minHeight: 38, justifyContent: 'center', paddingHorizontal: 8 },
  saveButton: { minHeight: 50, borderRadius: 6, backgroundColor: '#247d78', alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  error: { backgroundColor: '#fff3f2', borderWidth: 1, borderColor: '#efd8d5', borderRadius: 6, padding: 12, marginBottom: 10 },
  errorTitle: { color: '#8d4741', fontSize: 12, fontWeight: '800' },
  errorText: { color: '#975c56', fontSize: 11, lineHeight: 16, marginTop: 5 },
  retry: { minHeight: 42, justifyContent: 'center', alignSelf: 'flex-start', paddingHorizontal: 4 },
  retryText: { color: '#247d78', fontSize: 12, fontWeight: '800' },
  scanHeader: { minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 17 },
  scanTitle: { color: '#24384b', fontSize: 14, fontWeight: '800' },
  headerSpacer: { width: 44 },
  cameraWrap: { flex: 1, margin: 15, borderRadius: 9, overflow: 'hidden', backgroundColor: '#0d1c2e', justifyContent: 'center', alignItems: 'center' },
  scanFrame: { width: 236, height: 236, borderWidth: 2, borderColor: '#8ec7b9', borderRadius: 15 },
  scanHint: { position: 'absolute', bottom: 28, color: '#fff', fontSize: 12, fontWeight: '700' },
});

export default function App() { return <SafeAreaProvider><Access Library={AppContent}/></SafeAreaProvider>; }
