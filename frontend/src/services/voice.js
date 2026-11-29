/** Never put an ElevenLabs API key in VITE_* variables. Configure a server-side proxy URL. */
export async function speak(text, { voiceId } = {}) {
  const proxy = import.meta.env.VITE_VOICE_API_URL;
  if (proxy) {
    try {
      const response = await fetch(proxy, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voiceId }) });
      if (!response.ok) throw new Error(`Voice service returned ${response.status}`);
      const blob = await response.blob();
      const audio = new Audio(URL.createObjectURL(blob));
      await audio.play();
      return 'elevenlabs-proxy';
    } catch (error) { console.warn('Voice proxy unavailable; using browser speech.', error); }
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 0.94;
    window.speechSynthesis.speak(utterance);
    return 'browser-speech';
  }
  throw new Error('Speech is not supported by this browser.');
}
