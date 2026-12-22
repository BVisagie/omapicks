const paths = {
  capture: "M3 8V4h5m8 0h5v4M3 16v4h5m8 0h5v-4M7 8h10v8H7Z",
  compare: "M3 5h7v14H3zm11 0h7v14h-7z",
  caution: "M12 3 2 21h20L12 3ZM12 10v4m0 3v.2",
  search: "M18 10a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v2m0 18v2M1 12h2m18 0h2M4 4l1.5 1.5m13 13L20 20M4 20l1.5-1.5m13-13L20 4",
  moon: "M20 14A9 9 0 0 1 10 3a9 9 0 1 0 10 11Z",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  close: "m6 6 12 12M6 18 18 6",
  menu: "M3 6h18M3 12h18M3 18h18",
  pulse: "M2 12h5l3-9 4 18 3-9h5",
  expand: "M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6",
  play: "M4 4h16v16H4Zm5 4 6 4-6 4Z",
  grid: "M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3Zm11 0h7v7h-7Z",
  filter: "M3 6h18M6 12h12m-9 6h6",
  check: "m4 12 5 5L20 6",
  down: "m6 9 6 6 6-6",
  back: "M20 12H4m6-6-6 6 6 6",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
  terminal: "m4 5 7 7-7 7m9-1h7",
  layers: "m2 8 10-5 10 5-10 5Zm0 4 10 5 10-5M2 16l10 5 10-5",
  image: "M3 4h18v16H3ZM3 17l6-6 6 6m-2-2 4-4 4 4M15 8h1"
};
export const icon = (k, s = 18) =>
  `<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[k] ?? paths.grid}"/></svg>`;
export function sprite(k) {
  const tile = {
    capture: [
      "....aaaaaa......",
      "...ahhhhhha.....",
      "..aaahhhhhaaaa..",
      ".ahhhhhhhhhhhha.",
      "ahaaaaaaaahhaaaa",
      "ahhhaaddaaahhhaa",
      "ahhadwwwwdaahhaa",
      "ahadwwdaawdaahaa",
      "ahadwadadwdaahaa",
      "ahadwaddaadaahaa",
      "ahhadwwwwdaahhaa",
      "aaaahaddaaahhaaa",
      ".aaaaaaaaaaaaaa.",
      "..dddddddddddd.."
    ],
    note: [
      "..aaaaaaaaaaa...",
      ".ahhhhhhhhhhha..",
      ".ahaaaaaaaaaha..",
      ".ahahhhhhhhaha..",
      ".ahaaaaaaaaaha..",
      ".ahaaaaaaaahha..",
      ".ahahhhhhhaaah..",
      ".ahaaaaaaaaaah..",
      ".ahaaaaaaadddh..",
      ".ahahhhhadwwwh..",
      ".ahaaaaaadwwh...",
      ".ahaaaaaadhh....",
      ".ahhhhhhhh......",
      "..ddddddd......."
    ],
    pulse: [
      ".hhhhhhhhhhhhhh.",
      "haaaaaaaaaaaaaah",
      "hddddddddddddddh",
      "hdaddddhdddddddh",
      "hddddddhhddddddh",
      "hdddhddhhddhdddh",
      "hdhhhdhddhdhhhdh",
      "hdddhhhddhhddddh",
      "hddddhdddddddddh",
      "haaaaaaaaaaaaaah",
      ".aaaaaaaaaaaaaa.",
      "......ahha......",
      ".....ahhhha.....",
      "...aaaaaaaaaa..."
    ]
  }[k];
  const colors = { a: "var(--tone)", h: "color-mix(in srgb,var(--tone),white 47%)", d: "#25304b", w: "#111b30" };
  // Combine pixels of the same colour into one path to keep the homepage DOM small.
  const shapes = Object.entries(colors).map(([key, color]) => {
    let path = "";
    tile.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        if (row[x] === key) path += `M${x} ${y}h1v1h-1Z`;
      }
    });
    return `<path fill="${color}" d="${path}"/>`;
  });
  return `<svg width="40" height="35" viewBox="0 0 16 14" shape-rendering="crispEdges" aria-hidden="true">${shapes.join("")}</svg>`;
}
