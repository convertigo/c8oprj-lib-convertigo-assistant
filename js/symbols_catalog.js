if (typeof C8O === "undefined") {
  var C8O = {};
}

// The part of this project in the catalog of the "Server symbols" page of C8Oforms (Administration): the global symbols
// under assistant. that a server administrator may set for Tigo. The Private sequence SymbolsCatalog answers it, called
// by C8Oforms on the server only when this project is loaded; C8Oforms merges it with its own catalog without knowing
// Tigo. Entries follow C8Oforms' js/symbols_catalog.js (function s):
//   name         under assistant. only (C8Oforms refuses any other name from this library)
//   topic        "tigo"
//   type         text, boolean, enum, url or secret (a name ending in .secret is always secret: never shown)
//   def          the default written in the code, or null when there is none (tests/symbols_catalog.test.cjs checks it)
//   values       the choices of an enum
//   level        "app": a C8Oforms administrator may change it; "server": a server administrator only (secrets, addresses
//                that receive a secret, anything touching the server's limits, costs, code or data leaving the server)
//   effect       "now" (read at each use), "start", "login" or "run" (the agents started next)
//   readers      the projects that read it
//   advanced     shown with the advanced symbols only
//   label, description   { en, fr, es, it, "zh-CN" }
// Never a value: the page reads the values itself. Every name the code reads under assistant. is listed: C8Oforms shows a
// defined name it does not know as unknown. The levels are the product owner's choice (a security choice).
C8O.assistantSymbolsCatalog = (function () {
  var LIBRARY = "lib_ConvertigoAssistant";
  var PREFIX = "assistant.";
  var TOPIC = "tigo";
  var LANGUAGES = ["en", "fr", "es", "it", "zh-CN"];
  var ASSISTANT = ["lib_ConvertigoAssistant"];
  var BRIDGE = ["lib_ConvertigoAgentBridge"];

  var list = [];

  function texts(en, fr, es, it, zh) {
    return { en: en, fr: fr, es: es, it: it, "zh-CN": zh };
  }

  // s(name, type, def, options, label, description): def is the default written in the code, null when there is none.
  function s(name, type, def, options, label, description) {
    var entry = { name: name, topic: TOPIC, type: type, def: def, level: "server", effect: "now", readers: ASSISTANT };
    for (var key in options) {
      if (Object.prototype.hasOwnProperty.call(options, key)) {
        entry[key] = options[key];
      }
    }
    if (/\.secret$/.test(name)) {
      entry.type = "secret";
    }
    entry.label = label;
    entry.description = description;
    list.push(entry);
  }

  // ---- Quota of a No Code server (js/agent_bridge_client.js noCodeTigoQuota) ------------------------------------------
  // app: it chooses whose figures the gauge shows; it changes no key, no model and no cost.
  s("assistant.nocode.quota", "enum", "auto", { level: "app", values: ["auto", "user", "server"] },
    texts("Tigo quota shown", "Quota Tigo affiché", "Cuota de Tigo mostrada", "Quota di Tigo mostrata", "显示的 Tigo 额度"),
    texts(
      "What the usage gauge of the Tigo panel shows. auto: each user's own quota when C8Oforms gives one, else a note that the administrator manages the credit. user: each user's own quota only. server: the credit all users share, the one of the server's gateway key.",
      "Ce que montre la jauge d'usage du panneau Tigo. auto : le quota de chaque utilisateur quand C8Oforms le fournit, sinon une mention indiquant que l'administrateur gère le crédit. user : le quota de chaque utilisateur uniquement. server : le crédit partagé par tous les utilisateurs, celui de la clé de passerelle du serveur.",
      "Lo que muestra el indicador de uso del panel de Tigo. auto: la cuota de cada usuario cuando C8Oforms la proporciona; si no, un aviso de que el administrador gestiona el crédito. user: solo la cuota de cada usuario. server: el crédito que comparten todos los usuarios, el de la clave de pasarela del servidor.",
      "Cosa mostra l'indicatore di utilizzo del pannello Tigo. auto: la quota di ciascun utente quando C8Oforms la fornisce, altrimenti un avviso che il credito è gestito dall'amministratore. user: solo la quota di ciascun utente. server: il credito condiviso da tutti gli utenti, quello della chiave del gateway del server.",
      "Tigo 面板用量指示器显示的内容。auto：C8Oforms 提供时显示每个用户自己的额度，否则提示额度由管理员管理。user：仅显示每个用户自己的额度。server：所有用户共享的额度，即服务器网关密钥的额度。"));
  // app: it shows figures (budget, spent, balance), never the key, the account or the team.
  s("assistant.nocode.quota.visibility", "enum", "admins", { level: "app", values: ["admins", "all"] },
    texts("Who sees the shared credit", "Qui voit le crédit partagé", "Quién ve el crédito compartido", "Chi vede il credito condiviso", "谁可以查看共享额度"),
    texts(
      "With the shared server credit (Tigo quota shown: server). admins: only the administrators of No Code Studio see its figures. all: every user sees them. The others read that the administrator manages the credit.",
      "Avec le crédit partagé du serveur (quota Tigo affiché : server). admins : seuls les administrateurs de No Code Studio voient ses montants. all : tous les utilisateurs les voient. Les autres lisent que l'administrateur gère le crédit.",
      "Con el crédito compartido del servidor (cuota de Tigo mostrada: server). admins: solo los administradores de No Code Studio ven sus importes. all: todos los usuarios los ven. Los demás leen que el administrador gestiona el crédito.",
      "Con il credito condiviso del server (quota di Tigo mostrata: server). admins: solo gli amministratori di No Code Studio ne vedono gli importi. all: tutti gli utenti li vedono. Gli altri leggono che il credito è gestito dall'amministratore.",
      "使用服务器共享额度时（显示的 Tigo 额度：server）。admins：仅 No Code Studio 管理员可以查看其金额。all：所有用户都可以查看。其他人会看到额度由管理员管理的提示。"));

  // ---- Agent of a No Code server (js/agent_bridge_client.js NOCODE_SERVER_SYMBOLS) --------------------------------------
  // server: another agent sends the forms and their data to another provider and bills another account.
  s("assistant.nocode.provider", "enum", "convertigo", { values: ["convertigo", "vibe", "codex", "claude"] },
    texts("Tigo agent", "Agent de Tigo", "Agente de Tigo", "Agente di Tigo", "Tigo 代理"),
    texts(
      "The agent every No Code user runs: convertigo (the Convertigo LLM gateway), vibe, codex or claude. Another agent sends the forms and their data to another provider and bills another account. A conversation started on another agent asks for a new conversation.",
      "L'agent qu'utilise chaque utilisateur No Code : convertigo (la passerelle LLM de Convertigo), vibe, codex ou claude. Un autre agent envoie les formulaires et leurs données à un autre fournisseur et facture un autre compte. Une conversation commencée avec un autre agent demande d'en ouvrir une nouvelle.",
      "El agente que usa cada usuario No Code: convertigo (la pasarela LLM de Convertigo), vibe, codex o claude. Otro agente envía los formularios y sus datos a otro proveedor y factura otra cuenta. Una conversación iniciada con otro agente pide abrir una nueva.",
      "L'agente usato da ogni utente No Code: convertigo (il gateway LLM di Convertigo), vibe, codex o claude. Un altro agente invia i moduli e i loro dati a un altro fornitore e addebita un altro account. Una conversazione iniziata con un altro agente chiede di aprirne una nuova.",
      "每个 No Code 用户使用的代理：convertigo（Convertigo LLM 网关）、vibe、codex 或 claude。更换代理会将表单及其数据发送给另一家提供商，并由另一个账户计费。以其他代理开始的对话会要求新建对话。"));
  // server: the model sets the price of each request.
  s("assistant.nocode.model", "text", null, {},
    texts("Tigo model", "Modèle de Tigo", "Modelo de Tigo", "Modello di Tigo", "Tigo 模型"),
    texts(
      "The default model of that agent for every user, for example mistral-large-4. Empty: the agent's default. On the Convertigo agent a user may pick another model the gateway offers. The model sets the price of each request.",
      "Le modèle par défaut de cet agent pour tous les utilisateurs, par exemple mistral-large-4. Vide : le modèle par défaut de l'agent. Avec l'agent Convertigo, un utilisateur peut choisir un autre modèle proposé par la passerelle. Le modèle fixe le prix de chaque requête.",
      "El modelo predeterminado de ese agente para todos los usuarios, por ejemplo mistral-large-4. Vacío: el predeterminado del agente. Con el agente Convertigo, un usuario puede elegir otro modelo que ofrezca la pasarela. El modelo fija el precio de cada solicitud.",
      "Il modello predefinito di quell'agente per tutti gli utenti, ad esempio mistral-large-4. Vuoto: quello predefinito dell'agente. Con l'agente Convertigo un utente può scegliere un altro modello offerto dal gateway. Il modello determina il prezzo di ogni richiesta.",
      "该代理对所有用户的默认模型，例如 mistral-large-4。留空：使用代理的默认模型。使用 Convertigo 代理时，用户可以选择网关提供的其他模型。模型决定每次请求的价格。"));
  // server: a higher effort makes each request slower and dearer.
  s("assistant.nocode.reasoning", "enum", null, { values: ["minimal", "low", "medium", "high", "xhigh", "max"] },
    texts("Reasoning effort", "Effort de réflexion", "Esfuerzo de razonamiento", "Sforzo di ragionamento", "推理强度"),
    texts(
      "The default reasoning effort of the model for every user. Empty: the model's default. A higher effort makes each request slower and dearer; a level the model does not accept is brought to one it accepts.",
      "L'effort de réflexion par défaut du modèle pour tous les utilisateurs. Vide : celui du modèle. Un effort plus élevé rend chaque requête plus lente et plus chère ; un niveau que le modèle n'accepte pas est ramené à un niveau qu'il accepte.",
      "El esfuerzo de razonamiento predeterminado del modelo para todos los usuarios. Vacío: el del modelo. Un esfuerzo mayor hace cada solicitud más lenta y más cara; un nivel que el modelo no acepta se ajusta a uno que acepte.",
      "Lo sforzo di ragionamento predefinito del modello per tutti gli utenti. Vuoto: quello del modello. Uno sforzo maggiore rende ogni richiesta più lenta e più costosa; un livello che il modello non accetta viene ricondotto a uno che accetta.",
      "模型对所有用户的默认推理强度。留空：使用模型的默认值。强度越高，每次请求越慢、费用越高；模型不支持的级别会被调整为其支持的级别。"));
  // app: the default of a user preference; it changes no cost and sends nothing out.
  s("assistant.nocode.write_confirm", "enum", "off", { level: "app", values: ["off", "on"] },
    texts("Confirm before modifying", "Confirmer avant de modifier", "Confirmar antes de modificar", "Conferma prima di modificare", "修改前确认"),
    texts(
      "The default of the \"confirm before modifying\" preference for the users who never chose. on: Tigo asks before each change to a form or its data. off: it makes the changes directly.",
      "La valeur par défaut de la préférence « confirmer avant de modifier » pour les utilisateurs qui n'ont jamais choisi. on : Tigo demande avant chaque modification d'un formulaire ou de ses données. off : il modifie directement.",
      "El valor predeterminado de la preferencia «confirmar antes de modificar» para los usuarios que nunca eligieron. on: Tigo pregunta antes de cada cambio en un formulario o sus datos. off: hace los cambios directamente.",
      "Il valore predefinito della preferenza «conferma prima di modificare» per gli utenti che non hanno mai scelto. on: Tigo chiede prima di ogni modifica a un modulo o ai suoi dati. off: modifica direttamente.",
      "为从未设置过的用户提供“修改前确认”偏好的默认值。on：Tigo 在每次修改表单或其数据前先询问。off：直接修改。"));
  // app: what the instructions of a conversation hold; on by default, it saves a call at the start of each conversation.
  s("assistant.nocode.contract_preload", "boolean", "true", { level: "app", effect: "run", readers: BRIDGE },
    texts("Form contract in the instructions", "Contrat des formulaires dans les instructions", "Contrato de formularios en las instrucciones", "Contratto dei moduli nelle istruzioni", "指令中包含表单契约"),
    texts(
      "true: the instructions of the agent hold the core of the No Code form contract, which saves it a call at the start of each conversation. false leaves it out, to diagnose an issue. Applies to the conversations started next.",
      "true : les instructions de l'agent contiennent l'essentiel du contrat des formulaires No Code, ce qui lui évite un appel au début de chaque conversation. false l'en retire, pour diagnostiquer un problème. S'applique aux conversations suivantes.",
      "true: las instrucciones del agente incluyen lo esencial del contrato de formularios No Code, lo que le ahorra una llamada al inicio de cada conversación. false lo quita, para diagnosticar un problema. Se aplica a las conversaciones siguientes.",
      "true: le istruzioni dell'agente contengono l'essenziale del contratto dei moduli No Code, il che gli evita una chiamata all'inizio di ogni conversazione. false lo toglie, per diagnosticare un problema. Si applica alle conversazioni successive.",
      "true：代理的指令包含 No Code 表单契约的核心内容，可在每次对话开始时省去一次调用。false 则不包含，用于诊断问题。对之后开始的对话生效。"));

  // ---- Updates of Tigo on the server (js/agent_stack_server.js) ---------------------------------------------------------
  // server: preview installs reviewed pre-release code on the server.
  s("assistant.stack.channel", "enum", "stable", { values: ["stable", "preview"] },
    texts("Tigo update channel", "Canal de mise à jour de Tigo", "Canal de actualización de Tigo", "Canale di aggiornamento di Tigo", "Tigo 更新通道"),
    texts(
      "stable: the server is offered the released versions of Tigo only. preview: the reviewed pre-releases too. An unknown value counts as stable.",
      "stable : seules les versions publiées de Tigo sont proposées au serveur. preview : les pré-versions relues aussi. Une valeur inconnue vaut stable.",
      "stable: al servidor solo se le ofrecen las versiones publicadas de Tigo. preview: también las versiones preliminares revisadas. Un valor desconocido equivale a stable.",
      "stable: al server vengono proposte solo le versioni pubblicate di Tigo. preview: anche le pre-release verificate. Un valore sconosciuto vale stable.",
      "stable：仅向服务器提供 Tigo 的正式版本。preview：同时提供经过审核的预发布版本。未知值按 stable 处理。"));
  // server: who may install code on the server.
  s("assistant.stack.selfupdate", "enum", "admin", { values: ["admin", "authenticated", "all", "false"] },
    texts("Who may update Tigo", "Qui peut mettre à jour Tigo", "Quién puede actualizar Tigo", "Chi può aggiornare Tigo", "谁可以更新 Tigo"),
    texts(
      "Who may install or update the Tigo projects of this server from the Tigo panel. admin: an administrator or projects configuration session of the engine. authenticated: any signed-in user. all: anyone. false: nobody, updates are off.",
      "Qui peut installer ou mettre à jour les projets Tigo de ce serveur depuis le panneau Tigo. admin : une session administrateur ou configuration des projets du moteur. authenticated : tout utilisateur connecté. all : n'importe qui. false : personne, les mises à jour sont désactivées.",
      "Quién puede instalar o actualizar los proyectos de Tigo de este servidor desde el panel de Tigo. admin: una sesión de administrador o de configuración de proyectos del motor. authenticated: cualquier usuario conectado. all: cualquiera. false: nadie, las actualizaciones están desactivadas.",
      "Chi può installare o aggiornare i progetti Tigo di questo server dal pannello Tigo. admin: una sessione di amministratore o di configurazione dei progetti del motore. authenticated: qualsiasi utente connesso. all: chiunque. false: nessuno, gli aggiornamenti sono disattivati.",
      "谁可以在 Tigo 面板中安装或更新本服务器的 Tigo 项目。admin：引擎的管理员会话或项目配置会话。authenticated：任何已登录用户。all：任何人。false：任何人都不可以，更新已关闭。"));

  // ---- Feedback to Convertigo (js/agent_feedback.js, lib_ConvertigoMCP js/reporting.js) -----------------------------------
  // server: reports leave the server for Convertigo.
  s("assistant.feedback.policy", "enum", "user", { values: ["user", "off", "ask", "auto"], readers: ["lib_ConvertigoAssistant", "lib_ConvertigoMCP"] },
    texts("Feedback to Convertigo", "Retours à Convertigo", "Comentarios a Convertigo", "Segnalazioni a Convertigo", "向 Convertigo 反馈"),
    texts(
      "Whether Tigo sends Convertigo the frictions and errors it meets, masked. user: each user chooses. off: never. ask: Tigo asks before each report. auto: sent without asking. The reports leave the server; on a server, nothing is sent before Convertigo installs its feedback key.",
      "Si Tigo envoie à Convertigo, masqués, les difficultés et les erreurs qu'il rencontre. user : chaque utilisateur choisit. off : jamais. ask : Tigo demande avant chaque rapport. auto : envoyés sans demander. Les rapports quittent le serveur ; sur un serveur, rien ne part avant que Convertigo y installe sa clé de retours.",
      "Si Tigo envía a Convertigo, enmascarados, los problemas y errores que encuentra. user: cada usuario elige. off: nunca. ask: Tigo pregunta antes de cada informe. auto: se envían sin preguntar. Los informes salen del servidor; en un servidor, no se envía nada antes de que Convertigo instale su clave de comentarios.",
      "Se Tigo invia a Convertigo, mascherati, gli ostacoli e gli errori che incontra. user: ogni utente sceglie. off: mai. ask: Tigo chiede prima di ogni segnalazione. auto: inviate senza chiedere. Le segnalazioni escono dal server; su un server non viene inviato nulla prima che Convertigo vi installi la sua chiave delle segnalazioni.",
      "Tigo 是否将遇到的问题和错误（经脱敏处理）发送给 Convertigo。user：由每个用户选择。off：从不发送。ask：每次报告前询问。auto：不询问直接发送。报告会离开服务器；在服务器上，Convertigo 安装其反馈密钥之前不会发送任何内容。"));

  // ---- Where the agents live and the services they reach ----------------------------------------------------------------
  // server: the folder holds the runtimes, the keys and the conversations of every user.
  s("assistant.agents.directory", "text", null, { advanced: true, readers: ["lib_ConvertigoAssistant", "lib_ConvertigoAgentBridge", "lib_ConvertigoMCP"] },
    texts("Folder of the agents", "Dossier des agents", "Carpeta de los agentes", "Cartella degli agenti", "代理目录"),
    texts(
      "Absolute path of a dedicated folder where Tigo keeps the runtimes, keys and conversations of its agents. Empty: the agents folder of the engine workspace. A relative path or a filesystem root makes every Tigo request fail. Changing it moves nothing: the conversations of the former folder are no longer listed.",
      "Chemin absolu d'un dossier dédié où Tigo garde les environnements, les clés et les conversations de ses agents. Vide : le dossier agents de l'espace de travail du moteur. Un chemin relatif ou une racine du système de fichiers fait échouer toutes les requêtes de Tigo. Le changer ne déplace rien : les conversations de l'ancien dossier ne sont plus listées.",
      "Ruta absoluta de una carpeta dedicada donde Tigo guarda los entornos, las claves y las conversaciones de sus agentes. Vacío: la carpeta agents del espacio de trabajo del motor. Una ruta relativa o una raíz del sistema de archivos hace fallar todas las solicitudes de Tigo. Cambiarla no mueve nada: las conversaciones de la carpeta anterior dejan de aparecer.",
      "Percorso assoluto di una cartella dedicata in cui Tigo conserva gli ambienti, le chiavi e le conversazioni dei suoi agenti. Vuoto: la cartella agents dello spazio di lavoro del motore. Un percorso relativo o una radice del file system fa fallire tutte le richieste di Tigo. Cambiarla non sposta nulla: le conversazioni della cartella precedente non vengono più elencate.",
      "专用文件夹的绝对路径，Tigo 在其中保存代理的运行环境、密钥和对话。留空：使用引擎工作区的 agents 文件夹。相对路径或文件系统根目录会导致 Tigo 的所有请求失败。更改它不会移动任何内容：原文件夹中的对话将不再列出。"));
  // server: the service receives the server's gateway key (TigoServerQuota) and the feedback reports.
  s("assistant.tigo.access.host", "text", "backend-apps.convertigo.net", { advanced: true },
    texts("TigoAccess server", "Serveur TigoAccess", "Servidor TigoAccess", "Server TigoAccess", "TigoAccess 服务器"),
    texts(
      "Host name of the TigoAccess service of Convertigo, which reports the credit of the server's gateway key and receives the feedback reports. It receives that key: change it only for a test service given by Convertigo.",
      "Nom d'hôte du service TigoAccess de Convertigo, qui donne le crédit de la clé de passerelle du serveur et reçoit les rapports de retours. Il reçoit cette clé : ne le changez que pour un service de test fourni par Convertigo.",
      "Nombre de host del servicio TigoAccess de Convertigo, que informa del crédito de la clave de pasarela del servidor y recibe los informes de comentarios. Recibe esa clave: cámbielo solo por un servicio de prueba proporcionado por Convertigo.",
      "Nome host del servizio TigoAccess di Convertigo, che riporta il credito della chiave del gateway del server e riceve le segnalazioni. Riceve quella chiave: cambiarlo solo per un servizio di test fornito da Convertigo.",
      "Convertigo 的 TigoAccess 服务主机名，用于报告服务器网关密钥的额度并接收反馈报告。它会收到该密钥：仅在使用 Convertigo 提供的测试服务时才更改。"));

  // ---- Studio and hosted Assistant only: listed so that a server that has them does not show them as unknown -----------
  // server: a link shown to the users of a Studio; no effect on a server (AgentQuota sends none there).
  s("assistant.tigo.portal_url", "url", "https://backend-apps.convertigo.net/convertigo/projects/TigoAccess/DisplayObjects/mobile/home", { advanced: true },
    texts("TigoAccess portal (Studio)", "Portail TigoAccess (Studio)", "Portal de TigoAccess (Studio)", "Portale TigoAccess (Studio)", "TigoAccess 门户（Studio）"),
    texts(
      "Studio only, no effect on a server: the address of the TigoAccess portal the usage gauge of a Studio links to. https only, without query or fragment; any other value hides the link.",
      "Studio seulement, sans effet sur un serveur : l'adresse du portail TigoAccess vers lequel pointe la jauge d'usage d'un Studio. https uniquement, sans paramètres ni ancre ; toute autre valeur masque le lien.",
      "Solo Studio, sin efecto en un servidor: la dirección del portal TigoAccess al que enlaza el indicador de uso de un Studio. Solo https, sin parámetros ni ancla; cualquier otro valor oculta el enlace.",
      "Solo Studio, nessun effetto su un server: l'indirizzo del portale TigoAccess a cui rimanda l'indicatore di utilizzo di uno Studio. Solo https, senza parametri né ancora; qualsiasi altro valore nasconde il collegamento.",
      "仅限 Studio，对服务器无效：Studio 用量指示器链接到的 TigoAccess 门户地址。仅限 https，且不含查询参数或片段；其他值会隐藏该链接。"));
  // server: the address receives the key of the knowledge base.
  s("assistant.lrag.host.url", "url", null, { advanced: true },
    texts("Knowledge base address (hosted Assistant)", "Adresse de la base de connaissances (Assistant hébergé)", "Dirección de la base de conocimiento (Assistant alojado)", "Indirizzo della base di conoscenza (Assistant ospitato)", "知识库地址（托管 Assistant）"),
    texts(
      "Hosted Assistant only (assistant.convertigo.com): the address of its LightRAG knowledge base, which receives the knowledge base key. Empty, as on any other server: the questions to the knowledge base are relayed to the hosted Assistant.",
      "Assistant hébergé seulement (assistant.convertigo.com) : l'adresse de sa base de connaissances LightRAG, qui reçoit la clé de cette base. Vide, comme sur tout autre serveur : les questions à la base de connaissances sont relayées à l'Assistant hébergé.",
      "Solo Assistant alojado (assistant.convertigo.com): la dirección de su base de conocimiento LightRAG, que recibe la clave de esa base. Vacío, como en cualquier otro servidor: las preguntas a la base de conocimiento se reenvían al Assistant alojado.",
      "Solo Assistant ospitato (assistant.convertigo.com): l'indirizzo della sua base di conoscenza LightRAG, che riceve la chiave di questa base. Vuoto, come su qualsiasi altro server: le domande alla base di conoscenza vengono inoltrate all'Assistant ospitato.",
      "仅限托管 Assistant（assistant.convertigo.com）：其 LightRAG 知识库的地址，该地址会收到知识库密钥。留空（其他服务器均如此）：对知识库的提问会转发给托管 Assistant。"));
  // server: a secret.
  s("assistant.lrag.apikey.secret", "secret", null, { advanced: true },
    texts("Knowledge base key (hosted Assistant)", "Clé de la base de connaissances (Assistant hébergé)", "Clave de la base de conocimiento (Assistant alojado)", "Chiave della base di conoscenza (Assistant ospitato)", "知识库密钥（托管 Assistant）"),
    texts(
      "Hosted Assistant only: the key sent to its LightRAG knowledge base, at the knowledge base address. Not used on any other server. Never shown.",
      "Assistant hébergé seulement : la clé envoyée à sa base de connaissances LightRAG, à l'adresse de la base de connaissances. Inutilisée sur tout autre serveur. Jamais affichée.",
      "Solo Assistant alojado: la clave enviada a su base de conocimiento LightRAG, en la dirección de la base de conocimiento. No se usa en ningún otro servidor. Nunca se muestra.",
      "Solo Assistant ospitato: la chiave inviata alla sua base di conoscenza LightRAG, all'indirizzo della base di conoscenza. Non usata su nessun altro server. Mai mostrata.",
      "仅限托管 Assistant：发送到其 LightRAG 知识库（知识库地址）的密钥。其他服务器不使用。从不显示。"));

  // Names read under assistant. that the page must not offer, and why: none today. A server that defines a name under
  // assistant. that the catalog does not describe shows it as unknown, so a symbol the code reads is listed here only
  // when it must never appear on the page.
  var LEFT_OUT = {};

  function copy(value) {
    return JSON.parse(JSON.stringify(value));
  }

  return {
    library: LIBRARY,
    prefix: PREFIX,
    topic: TOPIC,
    languages: LANGUAGES.slice(),
    leftOut: copy(LEFT_OUT),
    // the entries, a copy for each caller
    symbols: function () {
      return copy(list);
    },
    // the answer of the sequence SymbolsCatalog
    build: function (version) {
      return { library: LIBRARY, version: String(version == null ? "" : version), symbols: copy(list) };
    }
  };
})();
