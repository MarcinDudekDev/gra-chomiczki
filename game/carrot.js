/* Chomiczki — Sprinterka, the carrot the hamster chases.
   The sprite sheet is drawn at runtime from SVG, in the same thick brown
   outline style as the hamster sprites. Frames 0..5: running away (seen from
   behind). Frames 6..7: turned around, laughing while being tickled.
   Frame 8: peeking back over its shoulder — the warning before a lane hop. */

export const CARROT_FRAMES = 9;
export const RUN_FRAMES = 6;
export const LOOK_FRAME = 8;
const FW = 256, FH = 320;

const INK = '#4a3426';
const ol = `stroke="${INK}" stroke-width="4" stroke-linejoin="round" stroke-linecap="round"`;
const limb = `fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"`;
const fine = `fill="none" stroke="${INK}" stroke-width="2.2" stroke-linecap="round" opacity=".55"`;

function leg(x, a) {
  const shoe = x < 100
    ? 'M70 236 C70 226 94 224 98 234 C99 241 72 243 70 236Z'
    : 'M106 236 C106 226 130 224 134 234 C135 241 108 243 106 236Z';
  const foot = x < 100 ? 82 : 118;
  return `<g transform="rotate(${a} ${x} 168)">
    <path ${limb} d="M${x} 168 C${x} 192 ${foot} 212 ${foot} 230"/>
    <path ${ol} fill="#4f9dff" d="${shoe}"/></g>`;
}

function arm(side, a, up) {
  // side -1 = left, 1 = right; `up` raises the arm for the tickle frames
  const sx = side < 0 ? 62 : 138;
  const hx = sx + side * 26, hy = up ? 70 : 138;
  const cx = sx + side * 14, cy = up ? 92 : 112;
  return `<g transform="rotate(${a} ${sx} 104)">
    <path ${limb} d="M${sx} 104 C${cx} ${cy} ${hx - side * 4} ${hy + (up ? 10 : -14)} ${hx} ${hy}"/>
    <circle ${ol} cx="${hx + side * 2}" cy="${hy + (up ? -4 : 4)}" r="9" fill="#fff"/></g>`;
}

function frameSvg({ legA = 0, armA = 0, bob = 0, leaf = 0, laugh = false, wiggle = 0, peek = false }) {
  const leaves = `<g transform="rotate(${leaf} 100 66)">
    <path ${ol} fill="#5cbf5a" d="M100 66 C84 50 72 30 76 10 C90 22 98 44 100 66Z"/>
    <path ${ol} fill="#3f9a45" d="M100 66 C112 46 128 34 146 34 C136 50 118 62 100 66Z"/>
    <path ${ol} fill="#6ccf63" d="M100 66 C96 44 100 22 112 6 C116 28 110 50 100 66Z"/></g>`;
  const body = `<path ${ol} fill="#ff8a3c" d="M60 80 C58 58 142 58 140 80 C138 130 114 188 100 214 C86 188 62 130 60 80Z"/>`;
  const shine = `<path d="M70 76 C70 66 90 62 96 64 C84 70 76 90 76 118 C72 104 70 90 70 76Z" fill="#ffb072"/>`;
  const ridges = `<path ${fine} d="M66 132 L80 130 M122 120 L134 118 M84 166 L94 164 M110 150 L120 148"/>`;
  const back = `<path ${fine} d="M80 96 L120 96 M76 112 L124 112"/>`;
  const face = `
    <path fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round" d="M76 98 Q86 86 96 98 M104 98 Q114 86 124 98"/>
    <path ${ol} fill="#7a2e1e" d="M80 112 C86 140 114 140 120 112 C108 118 92 118 80 112Z"/>
    <path fill="#ff8fa0" d="M90 128 C94 136 106 136 110 128 C104 126 96 126 90 128Z"/>
    <ellipse cx="70" cy="114" rx="8" ry="5" fill="#ff8fa0" opacity=".75"/>
    <ellipse cx="130" cy="114" rx="8" ry="5" fill="#ff8fa0" opacity=".75"/>`;
  // one cheeky eye and a grin showing round the right side of the back
  const peekFace = peek ? `
    <ellipse ${ol} cx="124" cy="92" rx="11" ry="12" fill="#fff"/>
    <circle cx="129" cy="93" r="5" fill="${INK}"/>
    <circle cx="131" cy="90" r="1.8" fill="#fff"/>
    <path fill="none" stroke="${INK}" stroke-width="4" stroke-linecap="round" d="M114 116 Q126 126 136 112"/>
    <ellipse cx="134" cy="106" rx="6" ry="4" fill="#ff8fa0" opacity=".75"/>` : '';
  const inner = laugh
    ? `${leg(88, legA)}${leg(112, -legA)}${leaves}${body}${shine}${ridges}${face}${arm(-1, armA, true)}${arm(1, -armA, true)}`
    : `${leg(112, -legA)}${leg(88, legA)}${arm(1, -armA, false)}${leaves}${body}${shine}${ridges}${back}${peekFace}${arm(-1, armA, false)}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${FW}" height="${FH}" viewBox="0 -10 200 250">
    <g transform="translate(0 ${bob}) rotate(${wiggle} 100 200)">${inner}</g></svg>`;
}

const frames = [];
for (let i = 0; i < RUN_FRAMES; i++) {
  const ph = i / RUN_FRAMES * Math.PI * 2;
  frames.push(frameSvg({
    legA: 30 * Math.cos(ph), armA: 32 * Math.cos(ph),
    bob: -6 * Math.abs(Math.sin(ph)), leaf: 7 * Math.sin(ph),
  }));
}
frames.push(frameSvg({ laugh: true, legA: 10, armA: 12, wiggle: -6, leaf: -8 }));
frames.push(frameSvg({ laugh: true, legA: -10, armA: -12, wiggle: 6, leaf: 8, bob: -5 }));
frames.push(frameSvg({ peek: true, legA: 14, armA: -20, wiggle: 9, leaf: 10 }));

/* Returns a canvas that fills in asynchronously; `onReady` fires once every
   frame is painted so the caller can flag the texture for re-upload. */
export function carrotSheet(onReady) {
  const c = document.createElement('canvas');
  c.width = FW * CARROT_FRAMES;
  c.height = FH;
  const x = c.getContext('2d');
  let left = frames.length;
  frames.forEach((svg, i) => {
    const img = new Image();
    img.onload = () => {
      x.drawImage(img, i * FW, 0, FW, FH);
      if (--left === 0) onReady();
    };
    img.onerror = () => {                          // never leave an invisible carrot
      x.fillStyle = '#ff8a3c';
      x.beginPath();
      x.moveTo(i * FW + 60, 70); x.lineTo(i * FW + 196, 70); x.lineTo(i * FW + 128, 290);
      x.fill();
      if (--left === 0) onReady();
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  });
  return c;
}

export const CARROT_ASPECT = FW / FH;
