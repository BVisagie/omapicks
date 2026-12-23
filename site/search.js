const extra = {
  screenshots: [
    "screenshots",
    "take a screenshot",
    "take screenshots",
    "capture screen",
    "screen shot",
    "snipping tool",
    "screengrab",
    "print screen"
  ],
  "screen-recording": [
    "screen recorder",
    "record my screen",
    "record a video",
    "record screen",
    "screen video",
    "screen recordings",
    "video recording"
  ],
  battery: ["battery life"],
  notes: ["take notes", "jot down a note", "sticky notes", "write a note"],
  "system-monitor": ["check cpu usage", "cpu usage", "memory usage", "system stats"],
  music: ["spotify", "spotify controls", "control spotify playback"],
  "phone-integration": ["android", "connect phone", "kde connect"],
  "app-network-blocking": ["per app firewall", "block an app"]
};
const norm = (v) => (v || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// The index holds public category names, aliases and published options only.
function createSearch(types) {
  const words = (s) =>
    String(s || "")
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\blog[\s-]+out\b/g, "logout")
      .replace(/nightlight/g, "night light")
      .replace(/wi[\s-]?fi/g, "wifi")
      .replace(/screen\s*shots?/g, "screenshot")
      .replace(/to[\s-]?do\b/g, "todo")
      .match(/[a-z0-9]+/g) || [];
  const ignore = new Set(
    words(
      "i me my own much we our you can could would a an the how why what is are it going am do does did help please on to with at of for from into in out and your want like need looking get best omarchy plugin plugins tool tools linux laptop computer pc check show see using currently use"
    )
  );
  const synonym = {
    monitoring: "monitor",
    tracking: "track",
    observing: "monitor",
    watching: "watch",
    lower: "dim",
    reduce: "dim",
    brighten: "brighter",
    airpods: "headphone",
    swap: "switch",
    taking: "take",
    recently: "history",
    recent: "history",
    sleeping: "sleep",
    asleep: "sleep",
    draining: "drain",
    hot: "temperature",
    overheating: "temperature",
    overheat: "temperature",
    dimming: "dimming",
    locking: "lock",
    shutting: "turn",
    shut: "turn",
    goes: "turn",
    timed: "timeout",
    suspending: "sleep",
    turning: "turn",
    download: "downloads",
    pr: "pull",
    prs: "pull",
    left: "remaining",
    temp: "temperature",
    temps: "temperature",
    temperatures: "temperature",
    thermal: "temperature",
    thermals: "temperature",
    disk: "storage",
    drive: "storage",
    ssd: "storage",
    hdd: "storage",
    free: "available",
    remaining: "remaining",
    end: "kill",
    terminate: "kill",
    processes: "process",
    apps: "app",
    programmes: "app",
    past: "history",
    old: "history",
    previously: "history",
    backgrounds: "wallpaper",
    euros: "euro",
    make: "create",
    launching: "launch",
    launcher: "launch",
    colour: "color",
    ram: "memory",
    processor: "cpu",
    utilization: "usage",
    consumption: "usage",
    eating: "usage",
    pic: "image",
    picture: "image",
    photo: "image",
    screenie: "screenshot",
    screengrab: "screenshot",
    capture: "capture",
    snip: "screenshot",
    snap: "screenshot",
    recording: "record",
    recorder: "record",
    recordings: "record",
    recorded: "record",
    writing: "write",
    notepad: "note",
    audio: "sound",
    music: "music",
    song: "music",
    songs: "music",
    headset: "headphone",
    earbuds: "headphone",
    earphones: "headphone",
    earbud: "headphone",
    earphone: "headphone",
    shortcuts: "shortcut",
    keybind: "shortcut",
    keybindings: "shortcut",
    keybinds: "shortcut",
    hotkey: "shortcut",
    hotkeys: "shortcut",
    mic: "microphone",
    brightness: "brightness",
    program: "app",
    programs: "app",
    applications: "app",
    application: "app",
    changing: "change",
    set: "change",
    customize: "change",
    pairing: "pair",
    connect: "pair",
    connecting: "pair",
    control: "manage",
    manage: "manage",
    suspend: "sleep",
    awake: "wake",
    resume: "resume",
    background: "wallpaper",
    usage: "usage",
    utilisation: "usage",
    find: "search",
    lookup: "search",
    searching: "search",
    copying: "copy",
    current: "now",
    latest: "now",
    temperature: "temperature",
    networking: "network",
    multiple: "multi",
    monitors: "monitor",
    displays: "display",
    windows: "window",
    switching: "switch",
    syncing: "sync",
    synchronization: "sync",
    synchronise: "sync",
    synchronize: "sync",
    prevent: "stop",
    disable: "stop",
    extract: "copy",
    readout: "usage",
    grab: "copy",
    pull: "copy",
    darken: "dim",
    internet: "network",
    speed: "speed",
    zone: "zone",
    scheduled: "schedule",
    record: "record"
  };
  const keyWords = (s) => [
    ...new Set(
      words(s)
        .filter((k) => !ignore.has(k))
        .map((k) => synonym[k] || (/^[a-z]{3,}s$/.test(k) && !/(ss|us|is|os)$/.test(k) ? k.slice(0, -1) : k))
    )
  ];
  const intents = {
    "endpoint-monitoring":
      "site website endpoint url uptime outage downtime service health http status check availability",
    containers: "docker containers logs running status",

    "power-menu": "power session menu logout suspend shutdown restart computer reboot hibernate lock",
    mail: "email inbox read unread status messages gmail",

    launcher: "launch start open app search shortcut command palette",
    notifications:
      "past history notifications messages alerts do not disturb mute silence quiet stop block hide disturb mode silence",
    github: "pull request pr review issues notifications repositories actions",
    "keyboard-layouts": "keyboard language layout switch change input",
    "system-monitor":
      "fan speed cpu memory usage processes load slow running stats performance resources apps task manager eating ram gpu graph storage space available remaining temperature sensors heat",
    "app-network-blocking": "block app network access disconnect offline firewall traffic outgoing",
    "network-diagnostics": "network speed monitor traffic bandwidth upload download data usage rates",
    battery: "power health charge remaining percentage battery life level drain power draw",
    "peripheral-battery": "mouse keyboard headphones battery level charge bluetooth devices remaining",
    hotspots: "share wifi hotspot tether wireless network connection",
    network: "configure settings connect join wifi network wireless ethernet change password",
    "keybinding-managers": "create change keyboard shortcuts edit remap keys bindings custom",
    "shortcut-guides": "learn keyboard shortcuts practice list search cheat sheet remember",
    "world-clocks": "time around world local timezone locations cities clock compare zones",
    "file-search": "find file name folder location path open downloads",
    "file-sync": "sync folders files between machines computers devices",
    "phone-integration": "pair android mobile phone transfer sms send text messages",
    "screen-recording": "record screen desktop video movie screencast save",
    screenshots:
      "take save screenshot region window crop blur edit annotate redact scrolling print screen image capture",
    ocr: "copy text screenshot image screen grab extract OCR picture photo recognize read scan",
    "screen-time": "time spent apps screen usage track digital wellbeing",
    "read-aloud": "read out loud aloud text clipboard speech voice",
    "color-picker": "copy pick color hex screen sample pixel eyedropper code",
    music: "manage spotify media playback song player pause stop skip previous next track",
    "music-players": "stream listen music library play songs playlist client",
    "keep-awake": "keep screen awake stop sleep prevent lock presentation caffeine stay display",
    "idle-sleep": "automatic lock sleep idle inactivity after screen timer",
    notes: "take quick sticky note jot write ideas app scratchpad desktop save",
    focus: "schedule work focus timer pomodoro concentration break study sessions productive",
    tasks: "todo list reminders track tasks manage",
    "timers-alarms": "start countdown timer kitchen minutes change alarm create",
    wallpaper: "change wallpaper animated live video desktop rotate automatic",
    "themes-appearance": "change theme style dark light mode color desktop appearance",
    "display-monitors":
      "switch change multi monitor layout arrange external display second resolution screen refresh rate",
    brightness: "adjust dim screen brightness backlight display",
    calendar: "calendar google events schedule ical caldav appointments agenda",
    "night-light": "night light warmer blue filter reduce screen tint eyes",
    bluetooth: "pair headphones bluetooth earbuds wireless speaker device connect",
    audio: "mute unmute microphone volume change sound output input speaker",
    weather: "weather today tomorrow rain forecast outside umbrella going temperature",
    "weather-radar": "weather rain radar map storms precipitation",
    "window-management": "switch window app open alt tab search jump",
    workspaces: "change workspace switch virtual desktop move",
    clipboard: "clipboard history copy paste previous copied text snippets manager",
    "dev-ports": "ports local running development servers listening localhost",
    "system-updates": "package system updates upgrade arch linux",
    vpn: "manage vpn switch tunnel proton tailscale connection",
    "currency-conversion": "convert calculator currency dollar euro exchange rates usd eur",
    "crypto-prices": "crypto bitcoin watch price track currency btc",
    "feed-readers": "rss news read feeds headlines",
    "agent-history": "resume agent session history codex claude chat",
    "agent-monitoring": "running agent session monitor coding",
    "password-manager": "password manager vault store credentials autofill",
    "keyboard-lighting": "dim brighter dimmer raise lower keyboard backlight adjust brightness rgb light lighting",
    "smart-home": "control home smart lights switches devices",
    "lock-screen": "change lock screen appearance wallpaper",
    "desktop-clocks": "desktop clock display time bar",
    "stock-quotes": "stock prices market follow watchlist ticker"
  };
  const tokens = (t) =>
    [t.title, t.desc, ...t.aliases, ...(extra[t.id] || []), intents[t.id], ...t.built].filter(Boolean);
  const index = types.map((t) => {
    const keys = tokens(t);
    return {
      t,
      title: norm(t.title),
      keys: keys.slice(2).map(norm),
      titleWords: keyWords(t.title),
      tags: new Set(keyWords(keys.join(" "))),
      picks: t.picks.map((p, i) => ({
        i,
        p,
        name: norm(p.name),
        author: norm(p.author),
        tokens: keyWords(p.name)
      }))
    };
  });
  function closeWord(a, b) {
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 4 || Math.abs(a.length - b.length) > 1) return false;
    if (a.length < b.length) return closeWord(b, a);
    let i = 0;
    while (a[i] === b[i]) i++;
    if (a.length !== b.length) return a.slice(i + 1) === b.slice(i);
    return (
      a.slice(i + 1) === b.slice(i + 1) ||
      (a[i] === b[i + 1] && b[i] === a[i + 1] && a.slice(i + 2) === b.slice(i + 2))
    );
  }
  const entriesByName = new Set(index.flatMap((t) => t.picks.map((p) => p.name)));
  function match(q) {
    const n = norm(q);
    if (!n)
      return q.trim()
        ? []
        : index.map(({ t }) => ({ t, picks: [], priority: 8 })).sort((a, b) => a.t.title.localeCompare(b.t.title));
    const raw = words(q),
      tokens = keyWords(q);
    // Distinguish the display from the verb in requests about metrics and services.
    const monitored = new Set([
      "battery",
      "charge",
      "docker",
      "container",
      "website",
      "site",
      "uptime",
      "endpoint",
      "service",
      "url",
      "cpu",
      "temperature",
      "gpu",
      "memory",
      "process",
      "resource",
      "fan",
      "storage",
      "network",
      "traffic",
      "bandwidth",
      "weather",
      "agent",
      "price",
      "stock",
      "crypto",
      "usage",
      "time",
      "sport",
      "score"
    ]);
    const verb =
      tokens.length > 1 &&
      tokens.some((k) => ["monitor", "track", "watch"].includes(k)) &&
      tokens.some((k) => monitored.has(k)) &&
      !tokens.some((k) =>
        [
          "screen",
          "display",
          "external",
          "resolution",
          "refresh",
          "brightness",
          "layout",
          "hdmi",
          "second"
        ].includes(k)
      );
    const terms = verb ? tokens.filter((k) => !["monitor", "track", "watch"].includes(k)) : tokens;
    const set = new Set(terms);
    const includes = (...a) => a.every((k) => set.has(k));
    const any = (...a) => a.some((k) => set.has(k));
    // Interpret the action first. Match remaining words against the feature, so a
    // common verb cannot outweigh an explicit task or device name.
    const screen = any("screen", "monitor", "display");
    const playback = any("music", "media", "song", "playback", "spotify");
    // A playback timer is outside the reviewed system sleep and player-control tasks.
    if (includes("sleep", "timer") && (playback || any("podcast", "radio", "sound")) &&
        !any("system", "idle", "screen", "inactivity") && !entriesByName.has(n)) return [];
    const recording = any("record", "screencast");
    const capture = any("capture", "screenshot", "snipping");
    const timed =
      any("idle", "inactivity", "timeout", "after", "delay", "minute", "hour") ||
      raw.includes("seconds") ||
      (raw.includes("second") && raw.includes("in"));
    const toggle = any(
      "turn",
      "off",
      "stop",
      "enable",
      "toggle",
      "deactivate",
      "activate",
      "disconnect",
      "start",
      "switch"
    );
    const prevent =
      raw.some((w) => ["stop", "prevent", "avoid", "keep", "stay", "never", "dont"].includes(w)) ||
      /don[’']t/i.test(q);
    const sleep = any("sleep", "lock", "dimming", "dim", "suspend", "blank", "standby", "off");
    const keep =
      prevent &&
      (any("sleep", "wake", "lock", "dimming", "standby", "timeout") ||
        (screen && (sleep || any("black", "dark") || raw.includes("on"))));
    const powerAction =
      any("shutdown", "reboot", "logout", "hibernate") ||
      (includes("turn", "down") && raw.includes("shut")) ||
      (any("restart", "off") &&
        terms.every((w) =>
          ["now", "turn", "off", "power", "system", "machine", "restart", "switch", "device"].includes(w)
        ) &&
        raw.some((w) =>
          ["pc", "computer", "laptop", "power", "machine", "system", "restart", "shutdown"].includes(w)
        ));
    const screenControl =
      screen &&
      !any(
        "record",
        "capture",
        "screenshot",
        "screencast",
        "notification",
        "brightness",
        "light",
        "backlight",
        "wallpaper",
        "share",
        "sharing",
        "time",
        "saver",
        "screensaver"
      );
    const displayOff =
      screenControl &&
      !timed &&
      !keep &&
      !any("sleep", "lock", "wake") &&
      (includes("off") || raw.includes("disable") || raw.includes("enable"));
    const hardware =
      any("cpu", "gpu", "storage", "memory", "system") ||
      (verb &&
        tokens.includes("monitor") &&
        includes("temperature") &&
        !any("weather", "outside", "color", "room", "light")) ||
      raw.some((k) =>
        ["laptop", "computer", "pc", "processor", "overheating", "hardware", "overheat"].includes(k)
      );
    const verbs = new Set([
      "turn",
      "off",
      "enable",
      "toggle",
      "deactivate",
      "activate",
      "stop",
      "disconnect",
      "start"
    ]);
    if (any("off") || raw.includes("on")) verbs.add("switch");
    const subject = terms.filter((w) => !verbs.has(w));
    const query = toggle && subject.length ? subject : terms;
    function scopedIntent() {
      if (recording && (screen || any("video", "screencast", "desktop"))) return "screen-recording";
      if (capture && screen && !any("text", "ocr", "color")) return "screenshots";
      if (keep) return "keep-awake";
      if (includes("event") && any("view", "browse", "calendar", "agenda", "upcoming")) return "calendar";
      if (includes("date") && terms.every((k) => ["date", "today", "s", "popup"].includes(k))) return "calendar";
      if (powerAction && !screen) return "power-menu";
      if (screen && includes("off", "without", "sleep")) return "power-menu";
      if (includes("screen", "time") && !any("lock", "sleep", "timer", "timeout")) return "screen-time";
      if (screen && any("long", "spent", "spend", "usage") && !any("cpu", "memory")) return "screen-time";
      if (any("off", "stop") && any("sleep", "lock") && !any("appearance", "wallpaper", "theme"))
        return "idle-sleep";
      if ((timed && (screenControl || any("sleep", "lock", "off"))) || (screenControl && any("sleep", "timeout")))
        return "idle-sleep";
      if (displayOff) return "display-monitors";
      if (
        screenControl &&
        any(
          "switch",
          "second",
          "external",
          "multi",
          "dual",
          "arrange",
          "resolution",
          "rotate",
          "hdmi",
          "layout",
          "refresh",
          "mirror",
          "mirroring"
        )
      )
        return "display-monitors";
      if (any("notification", "alert") && (toggle || any("block", "silence", "quiet", "mute")))
        return "notifications";
      if (any("mute", "unmute", "volume") && !any("notification", "alert", "music", "player", "media"))
        return "audio";
      if (any("disturb", "dnd")) return "notifications";
      if (playback && any("stop", "off", "pause", "skip", "resume", "manage")) return "music";
      if (
        any("backlight", "light", "lighting", "rgb", "brightness", "dim", "brighter", "dimmer") &&
        includes("keyboard")
      )
        return "keyboard-lighting";
      if (any("brightness", "backlight", "dim", "brighter", "dimmer") && !any("night", "keyboard"))
        return "brightness";
      if (toggle && includes("hotspot")) return "hotspots";
      if (toggle && includes("vpn")) return "vpn";
      if (toggle && includes("wifi")) return "network";
      if (toggle && includes("bluetooth") && !any("battery")) return "bluetooth";
      if (toggle && any("sound", "microphone", "volume", "speaker")) return "audio";
      if (includes("night", "light")) return "night-light";
      if (any("dark", "light") && includes("mode")) return "themes-appearance";
      if (includes("weather") && !any("map", "storm", "radar")) return "weather";
      if (includes("battery") && any("peripheral", "mouse", "keyboard", "bluetooth", "headphone"))
        return "peripheral-battery";
      if (includes("timer") && !any("focus", "pomodoro", "break", "screen", "work", "idle", "sleep", "prayer"))
        return "timers-alarms";
      if (
        includes("keyboard") &&
        !any("shortcut", "light", "brightness", "battery", "backlight", "rgb", "bluetooth") &&
        /\b(?:german|french|spanish|english|dutch|arabic|chinese|japanese|language|layout)\b/i.test(q)
      )
        return "keyboard-layouts";
      if (any("port") && !any("firewall", "ufw", "inbound", "block", "forward")) return "dev-ports";
      if ((includes("process") || includes("app", "kill")) && any("kill", "stop", "close", "quit", "force"))
        return "dev-ports";
      if (includes("app") && any("firewall", "block") && !any("notification")) return "app-network-blocking";
      if (any("pomodoro", "pomodoros")) return "focus";
      if (
        verb &&
        any("network", "bandwidth", "traffic") &&
        !any("firewall", "block", "app", "hotspot", "vpn", "pair")
      )
        return "network-diagnostics";
      if (any("website", "endpoint", "uptime", "url", "downtime")) return "endpoint-monitoring";
      if (any("container", "docker")) return "containers";
      if (includes("fan") && any("speed", "system", "cpu", "gpu")) return "system-monitor";
      if (
        hardware &&
        any("temperature", "space", "storage", "load", "usage", "performance", "stats", "fan") &&
        !any("network", "time", "game", "battery")
      )
        return "system-monitor";
      if (
        includes("battery") &&
        any("remaining", "percentage", "charge", "health") &&
        !any("mouse", "peripheral", "keyboard", "headphone", "phone", "device")
      )
        return "battery";
      return "";
    }
    const scoped = scopedIntent();
    const context =
      scoped === "calendar" && includes("date") && !includes("event")
        ? "Check a date with the built-in clock"
        : scoped === "system-monitor" && includes("fan")
          ? "Related task · Fan readings and controls have not been verified."
          : scoped === "system-monitor" && any("temperature", "storage")
            ? "Related task · CPU and memory are reviewed. Check sensor and storage support separately."
            : scoped === "dev-ports" && any("process", "kill")
              ? "Related task · Only processes listening on a local port"
              : scoped === "display-monitors" && displayOff
                ? "Display outputs · For automatic timeouts, see Idle & Sleep Settings."
                : "";

    function preferIntent() {
      if (includes("spotify", "client")) return "music-players";
      if (includes("text") && ["screenshot", "image", "screen", "ocr"].some((k) => set.has(k))) return "ocr";
      if (includes("time") && /\b(?:in|zones?|world|cities)\b/i.test(q)) return "world-clocks";
      if (includes("spotify") && !includes("client")) return "music";
      if (includes("launch", "app") && !includes("dock")) return "launcher";
      if (includes("share", "wifi")) return "hotspots";
      if (includes("network", "app", "block")) return "app-network-blocking";
      if (includes("keyboard", "shortcut", "learn")) return "shortcut-guides";
      if (includes("keyboard", "shortcut", "change")) return "keybinding-managers";
      if (includes("sleep", "stop")) return "keep-awake";
      if (includes("focus", "timer")) return "focus";
      if (includes("screenshot") && !entriesByName.has(n)) return "screenshots";
      return "";
    }
    const prefer = scoped || preferIntent();
    const offerAwake =
      scoped === "idle-sleep" &&
      !any("after", "minute", "hour", "delay") &&
      any("off", "stop") &&
      any("sleep", "lock", "timeout", "idle");
    const rows = [];
    for (const { t, title, titleWords, tags, keys, picks: entries } of index) {
      const picks = entries.filter((r) => r.name.includes(n) || r.author.includes(n));
      const exact = picks.find((r) => r.name === n);
      let priority =
        title === n
          ? 0
          : exact
            ? 1
            : extra[t.id]?.some((k) => norm(k) === n)
              ? 2
              : keys.includes(n)
                ? 3
                : title.startsWith(n)
                  ? 4
                  : picks.length
                    ? 5
                    : title.includes(n) || keys.some((k) => k.includes(n))
                      ? 6
                      : norm(t.desc).includes(n)
                        ? 7
                        : 99;
      let approximate = false,
        weight = 0;
      if (prefer === t.id && !exact && title !== n) priority = Math.min(1.5, priority);
      if (scoped === "display-monitors" && displayOff && ["idle-sleep", "power-menu"].includes(t.id))
        priority = Math.min(t.id === "power-menu" ? 2 : 3, priority);
      const showAwake = offerAwake && t.id === "keep-awake";
      if (showAwake) priority = Math.min(2, priority);
      if (scoped && t.id !== scoped && !exact && title !== n && !showAwake) {
        if (scoped === "display-monitors" && displayOff && !["idle-sleep", "power-menu"].includes(t.id)) continue;
        if (scoped === "network-diagnostics" && verb) continue;
        if (scoped === "power-menu" || (scoped === "screen-time" && t.id === "display-monitors")) continue;
        if (scoped === "audio" && t.id === "notifications") continue;
        if (scoped === "night-light" && t.id === "keyboard-lighting") continue;
        if (scoped === "keyboard-lighting" && t.id !== "keyboard-lighting") continue;
        if (scoped === "timers-alarms" && t.id !== "timers-alarms") continue;
        if (
          (toggle || prevent) &&
          [
            "keep-awake",
            "idle-sleep",
            "keyboard-lighting",
            "notifications",
            "music",
            "screen-recording",
            "screenshots",
            "bluetooth",
            "network",
            "hotspots",
            "vpn",
            "audio"
          ].includes(scoped)
        )
          continue;
        if (scoped === "system-monitor" && hardware && ["weather", "night-light"].includes(t.id)) continue;
        if (scoped === "app-network-blocking" && t.id !== "firewall") continue;
        if (scoped === "dev-ports" && !["firewall", "system-monitor"].includes(t.id)) continue;
      }
      if (query.length) {
        let hits = 0,
          rough = 0;
        for (const k of query) {
          if (tags.has(k)) {
            hits++;
            weight += titleWords.includes(k) ? 5 : 3;
          } else if (k.length >= 3 && [...tags].some((v) => v.startsWith(k))) {
            hits++;
            weight += 1.5;
          } else if (k.length >= 5 && [...tags].some((v) => closeWord(k, v))) {
            rough++;
            weight += titleWords.some((v) => closeWord(k, v)) ? 4 : 1;
          }
        }
        const complete = hits === query.length;
        if (complete && priority > 7) priority = 8;
        if (priority === 99 && hits + rough === query.length && rough === 1) {
          priority = 10;
          approximate = true;
        }
        if (
          priority === 99 &&
          titleWords.some((k) => query.includes(k)) &&
          hits >= 2 &&
          hits / query.length >= 0.65 &&
          (!prefer || titleWords.some((v) => set.has(v)))
        )
          priority = 11;
        if (priority >= 8) {
          const related = entries.filter((r) => query.every((k) => r.tokens.includes(k)) || closeWord(r.name, n));
          if (related.length) {
            picks.push(...related);
            priority = Math.min(priority, 9);
            approximate = priority === 9 && related.every((r) => !query.every((k) => r.tokens.includes(k)));
          }
        }
      }
      if (priority !== 99)
        rows.push({
          t,
          picks,
          priority,
          exact,
          weight,
          approximate,
          context: showAwake
            ? "Temporary alternative · Stay awake during fullscreen apps, games or media playback."
            : t.id === scoped
              ? context
              : displayOff && t.id === "power-menu"
                ? "Includes a screen-off action in the session menu."
                : ""
        });
    }
    const full = rows.some((r) => r.priority <= 8 || (r.priority === 9 && !r.approximate));
    const strongTypo = rows.some((r) => r.priority === 10 && r.weight >= 4);
    return rows
      .filter(
        (r) =>
          !(full && (r.priority === 11 || r.approximate)) && !(strongTypo && r.priority === 10 && r.weight < 4)
      )
      .sort(
        (a, b) =>
          a.priority - b.priority ||
          (b.exact?.p.focus || 0) - (a.exact?.p.focus || 0) ||
          b.weight - a.weight ||
          a.t.title.localeCompare(b.t.title)
      );
  }

  return match;
}
