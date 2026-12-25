import { detectAll } from 'tinyld'
import { ref } from 'vue'

export const speechLanguages = {
  auto: 'Automatic', en: 'English', fr: 'Français', de: 'Deutsch', es: 'Español',
  pt: 'Português', it: 'Italiano', ko: '한국어', zh: '中文', ja: '日本語',
}
type Choice = keyof typeof speechLanguages
const key = 'openwaifu.speechLanguage'
function saved(): Choice {
  try {
    const language = localStorage.getItem(key)
    if (language && Object.hasOwn(speechLanguages, language)) return language as Choice
  } catch { /* Storage can be disabled. */ }
  return 'auto'
}
export const speechLanguage = ref<Choice>(saved())
export function saveSpeechLanguage() {
  try { localStorage.setItem(key, speechLanguage.value) } catch { /* Session only. */ }
}

const latin = ['en', 'fr', 'de', 'es', 'pt', 'it']
export function detectSpeechLanguage(text: string) {
  // Kana disambiguates Japanese sentences that also contain Han characters.
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja'
  if (/\p{Script=Hangul}/u.test(text)) return 'ko'
  if (/\p{Script=Han}/u.test(text)) return 'zh'
  if (/[¿¡ñÑ]/u.test(text) || /^(hola|gracias)\b/i.test(text)) return 'es'
  if (/^(ciao|grazie)\b/i.test(text)) return 'it'
  if (/^(bonjour|merci)\b/i.test(text)) return 'fr'
  if (/^(hallo|danke)\b/i.test(text)) return 'de'
  if (/^(olá|obrigad[oa])(?:\s|\p{P}|$)/iu.test(text)) return 'pt'
  if (/^(hello|hi|hey)\b/i.test(text)) return 'en'
  const [best, next] = detectAll(text, { only: latin })
  return best && best.accuracy >= .12 && best.accuracy - (next?.accuracy ?? 0) >= .06 ? best.lang : 'en'
}

// Keep text untouched for alignment. Languages follow the same order as the
// newline-delimited segments, including each independently appended batch.
export function localPlan(parts: string[], choice = speechLanguage.value) {
  const languages = parts.map(text => choice === 'auto' ? detectSpeechLanguage(text) : choice)
  return { text: parts.join('\n'), ...(languages.some(code => code !== 'en') && { languages }) }
}
