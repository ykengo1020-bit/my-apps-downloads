Minecraft AI (Windows版) v1.0.1
================================

Minecraftの世界にAIのプレイヤーを参加させて、ゲーム内チャットで話しかけたり、
専用ウィンドウのパネルから操作したりできるツールです。

■ 起動のしかた
  1. このフォルダを好きな場所に置きます(デスクトップやドキュメントなど)。
  2. 「Minecraft AI.exe」をダブルクリックします。
     「WindowsによってPCが保護されました」と出たら、「詳細情報」→「実行」を押してください。
  3. 設定でサーバーのアドレス・ポート・AIを設定して保存し、「接続する」を押します。
  ※ Node.js のインストールは不要です。

■ 必要なもの
  - Minecraft Java版 1.20.1 のサーバー(またはワールド)
    おすすめ: server.properties の online-mode=false にしたサーバー(ログイン方式は「オフライン」)
    ※ online-mode=false のサーバーはネットに公開せず、自分や友だちだけで使ってください。
  - AI(どれか1つ)
    LM Studio / Ollama(無料・PC内で動く)、Groq / OpenAI / Gemini / Claude(APIキーが必要)
    AIなしでも !follow などのコマンドは使えます。

■ ゲーム内での使い方(例)
  AI_Bot 木を10本集めてきて      … 名前を呼んで話しかける
  !goal 鉄のツルハシを作る        … ゴールを設定(段階を踏んで実行)
  !follow / !come / !stop         … ついてくる / 来る / 止まる

■ 設定などの保存場所
  resources\app\config.json に保存されます。新しい版に入れ替えるときは、このファイルをコピーしておいてください。

kengo Studio  https://kengo-studio.pages.dev/minecraft-ai/
Minecraftは Mojang Studios / Microsoft の商標です。本アプリは非公式のツールです。
