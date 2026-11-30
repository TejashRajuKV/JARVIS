'use strict';

// Shared delivery controls for the page and the local synthesis endpoint.
const EmotionVoice = (() => {
  const emotions = ['auto', 'professional', 'happy', 'excited', 'sad', 'angry'];
  const paces = ['steady', 'slow', 'fast'];
  const languages = { en: 'Indian English', hi: 'Hindi', te: 'Telugu', ta: 'Tamil', kn: 'Kannada' };
  const scripts = { hi: /\p{Script=Devanagari}/u, te: /\p{Script=Telugu}/u, ta: /\p{Script=Tamil}/u, kn: /\p{Script=Kannada}/u };
  const maxText = 360;

  function command(text) {
    const s = text.toLowerCase().trim().replace(/[.!?]+$/, '')
      .replace(/^(?:please|could you|can you|would you)\s+/, '').replace(/\s+please$/, '');
    if (/^(?:(?:enable|start|activate|turn on|switch on) (?:the )?emotion mode|(?:turn |switch )?emotion mode on)$/.test(s)) return true;
    if (/^(?:(?:disable|stop|deactivate|turn off|switch off) (?:the )?emotion mode|(?:turn |switch )?emotion mode off)$/.test(s)) return false;
    return null;
  }

  function delivery(text, settings, context = {}) {
    const detected = Object.keys(scripts).filter(lang => scripts[lang].test(text));
    const language = detected[0] || (Object.hasOwn(languages, settings.emotionLanguage) ? settings.emotionLanguage : 'en');
    const accent = detected.length > 1
      ? [...detected.map(lang => languages[lang]), ...(/\p{Script=Latin}/u.test(text) ? [languages.en] : [])].join(' and ')
      : languages[language];
    let emotion = settings.emotionTone;
    if (!emotions.slice(1).includes(emotion)) {
      const mood = context.signal?.confidence >= .6 ? context.signal.mood : '';
      if (context.alert || ['sad', 'anxious', 'stressed', 'frustrated', 'confused'].includes(mood)) emotion = 'professional';
      else if (/^(?:congratulations|great news|well done)\b/i.test(text)) emotion = 'excited';
      else if (mood === 'excited') emotion = 'excited';
      else if (['happy', 'positive'].includes(mood) || /^(?:good (?:morning|afternoon|evening)|welcome back|happy birthday)\b/i.test(text)) emotion = 'happy';
      else emotion = 'professional';
    }
    const pace = paces.includes(settings.emotionPace) ? settings.emotionPace : 'steady';
    return { emotion, pace, language, accent };
  }

  return { command, delivery, emotions, paces, languages, scripts, maxText };
})();
if (typeof module !== 'undefined') module.exports = EmotionVoice;
