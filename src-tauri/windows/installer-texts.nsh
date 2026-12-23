; What the installer's page "Choose what to install" says, in the ten languages of Nyxs. Read from
; installer-hooks.nsh once the languages are loaded. $NyxsOpens is the app the last page opens.
!macro NYXS_TEXTS lang title subtitle text code video later none open
  LangString nyxsAppsTitle ${LANG_${lang}} "${title}"
  LangString nyxsAppsSubtitle ${LANG_${lang}} "${subtitle}"
  LangString nyxsAppsText ${LANG_${lang}} "${text}"
  LangString nyxsAppsCode ${LANG_${lang}} "${code}"
  LangString nyxsAppsVideo ${LANG_${lang}} "${video}"
  LangString nyxsAppsLater ${LANG_${lang}} "${later}"
  LangString nyxsAppsNone ${LANG_${lang}} "${none}"
  LangString nyxsOpen ${LANG_${lang}} "${open}"
!macroend

!insertmacro NYXS_TEXTS ENGLISH \
  "Choose what to install" \
  "You can install one app or both." \
  "Select the apps you want on this computer and click Next." \
  "The AI agent for coding." \
  "The video editor with AI." \
  "You can add the other one later, with nothing more to download." \
  "Select at least one to continue." \
  "Open $NyxsOpens"
!insertmacro NYXS_TEXTS SPANISH \
  "Elige qué instalar" \
  "Puedes instalar una aplicación o las dos." \
  "Marca las aplicaciones que quieres en este equipo y pulsa Siguiente." \
  "El agente de IA para programar." \
  "El editor de vídeo con IA." \
  "La otra la puedes añadir después, sin descargar nada más." \
  "Marca al menos una para continuar." \
  "Abrir $NyxsOpens"
!insertmacro NYXS_TEXTS FRENCH \
  "Choisissez quoi installer" \
  "Vous pouvez installer une application ou les deux." \
  "Cochez les applications à installer sur cet ordinateur, puis cliquez sur Suivant." \
  "L'agent d'IA pour programmer." \
  "L'éditeur vidéo avec IA." \
  "Vous pourrez ajouter l'autre plus tard, sans rien télécharger de plus." \
  "Cochez-en au moins une pour continuer." \
  "Ouvrir $NyxsOpens"
!insertmacro NYXS_TEXTS GERMAN \
  "Wähle, was installiert wird" \
  "Du kannst eine App oder beide installieren." \
  "Wähle die Apps für diesen Computer aus und klicke auf Weiter." \
  "Der KI-Agent zum Programmieren." \
  "Der Videoeditor mit KI." \
  "Die andere kannst du später hinzufügen, ohne weiteren Download." \
  "Wähle mindestens eine aus, um fortzufahren." \
  "$NyxsOpens öffnen"
!insertmacro NYXS_TEXTS ITALIAN \
  "Scegli cosa installare" \
  "Puoi installare un'app o entrambe." \
  "Seleziona le app che vuoi su questo computer e fai clic su Avanti." \
  "L'agente IA per programmare." \
  "L'editor video con IA." \
  "Puoi aggiungere l'altra in seguito, senza scaricare altro." \
  "Selezionane almeno una per continuare." \
  "Apri $NyxsOpens"
!insertmacro NYXS_TEXTS PORTUGUESEBR \
  "Escolha o que instalar" \
  "Você pode instalar um aplicativo ou os dois." \
  "Marque os aplicativos que você quer neste computador e clique em Próximo." \
  "O agente de IA para programar." \
  "O editor de vídeo com IA." \
  "Você pode adicionar o outro depois, sem baixar mais nada." \
  "Marque pelo menos um para continuar." \
  "Abrir o $NyxsOpens"
!insertmacro NYXS_TEXTS INDONESIAN \
  "Pilih yang akan diinstal" \
  "Anda bisa menginstal satu aplikasi atau keduanya." \
  "Centang aplikasi yang Anda inginkan di komputer ini, lalu klik Lanjut." \
  "Agen AI untuk pemrograman." \
  "Editor video dengan AI." \
  "Yang lain bisa ditambahkan nanti, tanpa mengunduh apa pun lagi." \
  "Centang minimal satu untuk melanjutkan." \
  "Buka $NyxsOpens"
!insertmacro NYXS_TEXTS JAPANESE \
  "インストールするアプリの選択" \
  "どちらか一方でも、両方でもインストールできます。" \
  "このパソコンで使うアプリにチェックを入れて「次へ」をクリックしてください。" \
  "プログラミングのための AI エージェント。" \
  "AI を備えた動画エディター。" \
  "もう一方は後から追加できます。追加のダウンロードは不要です。" \
  "続けるには少なくとも 1 つ選んでください。" \
  "$NyxsOpens を開く"
!insertmacro NYXS_TEXTS KOREAN \
  "설치할 앱 선택" \
  "하나만 설치하거나 둘 다 설치할 수 있습니다." \
  "이 컴퓨터에서 사용할 앱을 선택하고 '다음'을 누르세요." \
  "코딩을 위한 AI 에이전트." \
  "AI 동영상 편집기." \
  "다른 앱은 나중에 추가할 수 있으며, 더 다운로드할 것은 없습니다." \
  "계속하려면 하나 이상 선택하세요." \
  "$NyxsOpens 열기"
!insertmacro NYXS_TEXTS HINDI \
  "चुनें कि क्या इंस्टॉल करना है" \
  "आप एक ऐप या दोनों इंस्टॉल कर सकते हैं।" \
  "इस कंप्यूटर पर जो ऐप चाहिए उन्हें चुनें और आगे पर क्लिक करें।" \
  "प्रोग्रामिंग के लिए AI एजेंट।" \
  "AI वाला वीडियो एडिटर।" \
  "दूसरा ऐप बाद में जोड़ सकते हैं, कुछ और डाउनलोड किए बिना।" \
  "जारी रखने के लिए कम से कम एक चुनें।" \
  "$NyxsOpens खोलें"
