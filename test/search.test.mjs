import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const read = (file) => readFileSync(new URL("../site/" + file, import.meta.url), "utf8");
const { domains, aliases } = JSON.parse(read("discovery.json"));
const createSearch = runInNewContext(read("search.js") + "\ncreateSearch");
const match = createSearch(
  domains.flatMap((domain) =>
    domain.types.map((id) => ({
      id,
      title: id.replaceAll("-", " "),
      desc: "",
      aliases: aliases[id] ?? [],
      picks: [],
      built: []
    }))
  )
);

const tests = {
  wallpaper: ["stop wallpaper", "pause animated wallpaper", "disable wallpaper"],
  battery: ["monitor battery", "monitor battery health", "track battery charge", "monitor my laptop battery"],
  containers: [
    "monitor docker",
    "docker logs",
    "monitor containers",
    "monitor docker containers",
    "monitor running containers"
  ],
  "endpoint-monitoring": [
    "monitor websites",
    "monitor a website",
    "monitor sites",
    "monitor uptime",
    "monitor a URL",
    "website monitoring"
  ],
  "network-diagnostics": [
    "network diagnostics",
    "monitor my network traffic",
    "track network usage",
    "monitor network",
    "network monitor",
    "monitor my network",
    "monitor bandwidth",
    "track network traffic"
  ],
  "power-menu": [
    "log out",
    "log-out",
    "logout",
    "shut down my pc",
    "shutdown now",
    "turn off my laptop",
    "power off",
    "turn off the display without sleep"
  ],
  "themes-appearance": ["light mode", "dark mode"],
  "screen-time": ["monitor screen time", "how long is my screen on"],
  "music-players": ["listen to music"],
  mail: ["read email"],
  clipboard: ["recently copied text"],
  notes: ["notes app", "best note taking plugin"],
  "window-management": ["swap windows", "window management"],
  "screen-recording": ["stop screen recording", "stop recording my screen", "start recording my display"],
  screenshots: ["stop screen capture", "turn off screenshot"],
  "keep-awake": [
    "prevent sleep",
    "prevent screen timeout",
    "prevent my screen from going black",
    "prevent screen from turning off",
    "stop screen from turning off",
    "keep my monitor awake",
    "don’t let my screen turn off",
    "keep my display on"
  ],
  "idle-sleep": [
    "suspend after 10 minutes",
    "turn off screen after 5 minutes",
    "turn off display after inactivity",
    "turn off sleep",
    "turn off screen lock",
    "disable lock screen",
    "disable sleep",
    "disable screen timeout",
    "monitor timeout",
    "turn off monitor in ten minutes"
  ],
  "display-monitors": [
    "turn off screen",
    "switch off monitor",
    "switch monitor",
    "switch display",
    "switch my external monitor",
    "turn off the external display",
    "turn off second monitor",
    "set up a second display"
  ],
  network: [
    "configure network",
    "network settings",
    "connect to my network",
    "turn off wifi",
    "turn on my wi-fi",
    "disconnect wifi",
    "disable WiFi",
    "toggle wifi"
  ],
  bluetooth: [
    "connect airpods",
    "turn off bluetooth",
    "enable bluetooth",
    "toggle bluetooth",
    "turn on bluetooth headphones"
  ],
  notifications: [
    "do not disturb mode",
    "hide notifications",
    "turn off notifications",
    "block notifications",
    "mute alerts",
    "turn on notifications"
  ],
  vpn: ["turn off vpn", "turn on vpn", "disable VPN", "disconnect vpn"],
  hotspots: ["turn off hotspot", "disable wifi hotspot", "turn on hotspot"],
  music: ["stop music", "pause my music", "stop playback", "turn off music"],
  "system-monitor": [
    "laptop overheating",
    "pc running hot",
    "check laptop temperature",
    "gpu overheating",
    "fan speed",
    "monitor fan speed",
    "monitor cpu usage",
    "monitor memory usage",
    "monitor GPU temperature",
    "monitor temperature"
  ],
  "sports-scores": ["sports"],
  "night-light": ["night light", "turn off night light", "nightlight"],
  "timers-alarms": ["countdown timer", "stop a timer"],
  "keyboard-lighting": [
    "turn off keyboard lights",
    "change keyboard backlight",
    "keyboard brightness",
    "switch off keyboard backlight",
    "dim keyboard",
    "dim my keyboard backlight",
    "lower keyboard brightness"
  ],
  brightness: ["turn up brightness", "change external monitor brightness", "turn the screen brightness down"],
  calendar: ["google calendar", "view my events", "show me the date", "browse upcoming events"],
  dictionary: ["dictionary", "define a word"],
  "shortcut-guides": ["shortcut guides"],
  audio: [
    "mute my laptop",
    "toggle mute",
    "bluetooth volume",
    "turn on microphone",
    "turn down the volume",
    "turn off sound"
  ]
};
test("action phrases rank the intended task ahead of unrelated keyword matches", () => {
  for (const [target, queries] of Object.entries(tests)) {
    for (const query of queries) assert.equal(match(query)[0]?.t.id, target, query);
  }
});
test("distinguish temporary sleep prevention from automatic timeouts", () => {
  for (const query of [
    "disable screen timeout",
    "disable sleep",
    "disable lock screen",
    "turn off sleep",
    "turn off screen lock"
  ]) {
    assert.ok(
      match(query).some((row) => row.t.id === "keep-awake" && row.context.includes("Temporary")),
      query
    );
  }
});

test("date lookup and media timers do not promise an unverified plugin capability", () => {
  assert.match(match("show me the date")[0].context, /built-in clock/);
  assert.equal(match("view my events")[0].context, "");
  for (const query of ["sleep timer for music", "podcast sleep timer", "Spotify sleep timer"])
    assert.equal(match(query).length, 0, query);
});
