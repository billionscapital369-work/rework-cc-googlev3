export const DEFAULT_KANNADA_ANNOUNCEMENT = 'ನಿಮ್ಮ ಸರದಿ ಬಂದಿದೆ, ದಯವಿಟ್ಟು ಸಿದ್ಧರಾಗಿ.';

export function playKannadaReadinessAlert(customText?: string): boolean {
  const phrase = customText?.trim() || DEFAULT_KANNADA_ANNOUNCEMENT;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(phrase);
    const voices = window.speechSynthesis.getVoices();
    const knVoice = voices.find((v) => v.lang.toLowerCase().startsWith('kn'));
    if (knVoice) {
      utterance.voice = knVoice;
    }
    utterance.lang = 'kn-IN';
    utterance.rate = 0.92;
    utterance.pitch = 1.0;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    return false;
  }
}
