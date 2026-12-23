import type { UpdateCardSpec } from "@/lib/updateCard";

/** A card of Nyxs Video, as a reference: its dev preview, the card harness and the tests use it, and
 *  the skill points at it as an example of the `timeline` scene. No mascot: Nyxs Video has none. */
export const SAMPLE_VIDEO_CARD: UpdateCardSpec = {
  v: 1,
  slides: [
    {
      title: {
        "en-US": "Ask in your own words", "es-ES": "Pídelo con tus palabras", "fr-FR": "Demandez avec vos mots",
        "de-DE": "Sag es einfach", "it-IT": "Chiedilo a parole tue", "pt-BR": "Peça com suas palavras",
        "id-ID": "Minta dengan katamu", "ja-JP": "ことばで頼むだけ", "ko-KR": "말로 부탁하세요", "hi-IN": "अपने शब्दों में कहें",
      },
      desc: {
        "en-US": "Say what you want and watch it change on the timeline.",
        "es-ES": "Di lo que quieres y míralo cambiar en la línea de tiempo.",
        "fr-FR": "Dites ce que vous voulez et voyez la timeline changer.",
        "de-DE": "Sag, was du willst, und sieh, wie sich die Timeline ändert.",
        "it-IT": "Di' cosa vuoi e guardalo cambiare nella timeline.",
        "pt-BR": "Diga o que quer e veja mudar na linha do tempo.",
        "id-ID": "Katakan maumu dan lihat linimasa berubah.",
        "ja-JP": "してほしいことを伝えると、タイムラインが変わります。",
        "ko-KR": "원하는 것을 말하면 타임라인이 바뀝니다.",
        "hi-IN": "जो चाहिए वह कहें और टाइमलाइन को बदलते देखें।",
      },
      scene: {
        kind: "timeline",
        ask: {
          "en-US": "add calm music", "es-ES": "ponle música tranquila", "fr-FR": "ajoute une musique calme",
          "de-DE": "ruhige Musik dazu", "it-IT": "metti musica calma", "pt-BR": "põe música calma",
          "id-ID": "tambah musik tenang", "ja-JP": "静かな音楽を入れて", "ko-KR": "잔잔한 음악 넣어줘", "hi-IN": "शांत संगीत जोड़ो",
        },
        clips: [
          { track: 0, from: 8, to: 46, look: "text" },
          { track: 1, from: 0, to: 40, look: "video" },
          { track: 1, from: 41, to: 100, look: "video" },
          { track: 2, from: 0, to: 100, look: "music", after: true },
        ],
      },
    },
    {
      title: {
        "en-US": "Captions that follow", "es-ES": "Subtítulos al ritmo", "fr-FR": "Des sous-titres calés",
        "de-DE": "Untertitel im Takt", "it-IT": "Sottotitoli a tempo", "pt-BR": "Legendas no ritmo",
        "id-ID": "Takarir yang pas", "ja-JP": "声に合う字幕", "ko-KR": "딱 맞는 자막", "hi-IN": "आवाज़ के साथ कैप्शन",
      },
      desc: {
        "en-US": "Every sentence lands where the voice says it, with no fixing.",
        "es-ES": "Cada frase cae donde la voz la dice, sin retocar nada.",
        "fr-FR": "Chaque phrase tombe là où la voix la dit, sans retouche.",
        "de-DE": "Jeder Satz sitzt da, wo die Stimme ihn sagt, ohne Nacharbeit.",
        "it-IT": "Ogni frase cade dove la voce la dice, senza ritocchi.",
        "pt-BR": "Cada frase cai onde a voz a diz, sem retoques.",
        "id-ID": "Tiap kalimat pas dengan suaranya, tanpa perbaikan.",
        "ja-JP": "文ごとに声の位置へぴったり。手直しはいりません。",
        "ko-KR": "문장마다 목소리에 딱 맞아 손볼 필요가 없어요.",
        "hi-IN": "हर वाक्य वहीं आता है जहाँ आवाज़ उसे कहती है।",
      },
      scene: {
        kind: "timeline",
        clips: [
          { track: 0, from: 4, to: 28, look: "captions", after: true },
          { track: 0, from: 31, to: 62, look: "captions", after: true },
          { track: 0, from: 66, to: 94, look: "captions", after: true },
          { track: 1, from: 0, to: 100, look: "video" },
          { track: 2, from: 4, to: 94, look: "audio" },
        ],
      },
    },
    {
      title: {
        "en-US": "And also", "es-ES": "Y además", "fr-FR": "Et aussi", "de-DE": "Und außerdem", "it-IT": "E inoltre",
        "pt-BR": "E também", "id-ID": "Dan juga", "ja-JP": "そのほか", "ko-KR": "그리고", "hi-IN": "और भी",
      },
      desc: {
        "en-US": "The full list is in What's new.", "es-ES": "La lista completa está en Novedades.",
        "fr-FR": "La liste complète est dans les nouveautés.", "de-DE": "Die ganze Liste steht unter Neuigkeiten.",
        "it-IT": "L'elenco completo è nelle novità.", "pt-BR": "A lista completa está em Novidades.",
        "id-ID": "Daftar lengkapnya ada di Yang baru.", "ja-JP": "すべての一覧は「新機能」にあります。",
        "ko-KR": "전체 목록은 새로운 기능에 있어요.", "hi-IN": "पूरी सूची “नया क्या है” में है।",
      },
      scene: {
        kind: "list",
        items: [
          {
            tag: "improved",
            text: {
              "en-US": "Heavy footage plays from a light copy.", "es-ES": "Los vídeos pesados van con una copia ligera.",
              "fr-FR": "Les vidéos lourdes passent par une copie légère.", "de-DE": "Schwere Videos laufen über eine leichte Kopie.",
              "it-IT": "I video pesanti usano una copia leggera.", "pt-BR": "Vídeos pesados usam uma cópia leve.",
              "id-ID": "Video berat diputar dari salinan ringan.", "ja-JP": "重い動画は軽いコピーで再生。",
              "ko-KR": "무거운 영상은 가벼운 사본으로 재생해요.", "hi-IN": "भारी वीडियो हल्की कॉपी से चलते हैं।",
            },
          },
          {
            tag: "fixed",
            text: {
              "en-US": "Zooming a clip no longer stutters.", "es-ES": "Acercar un clip ya no va a tirones.",
              "fr-FR": "Le zoom d'un clip ne saccade plus.", "de-DE": "Zoomen im Clip ruckelt nicht mehr.",
              "it-IT": "Lo zoom di un clip non va più a scatti.", "pt-BR": "O zoom de um clipe não trava mais.",
              "id-ID": "Zoom klip tidak lagi tersendat.", "ja-JP": "クリップのズームがなめらかに。",
              "ko-KR": "클립 확대가 끊기지 않아요.", "hi-IN": "क्लिप का ज़ूम अब अटकता नहीं।",
            },
          },
        ],
      },
    },
  ],
};
