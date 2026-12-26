// Shared vector artwork for the iPhone and web lobby.
const grooves = Array.from(
  { length: 53 },
  (_, i) =>
    `<circle r="${54 + i * 1.7}" fill="none" stroke="${i % 5 === 0 ? "#040406" : "#bdbcc3"}" stroke-width="${i % 11 === 0 ? 1.8 : 0.6}" opacity="${i % 5 === 0 ? 0.65 : i % 11 === 0 ? 0.36 : 0.19}"/>`,
).join("");
const shine = Array.from(
  { length: 40 },
  (_, i) =>
    `<path transform="rotate(${i * 1.2 - 48})" d="M0 -144L-4 -144L0 0L0 144L4 144L0 0Z" opacity="${0.013 + Math.pow(Math.sin((Math.PI * i) / 40), 2) * 0.065}" fill="#fff"/>`,
).join("");
export const vinyl = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 300"><defs>
<linearGradient id="face" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#48484d"/><stop offset=".36" stop-color="#151517"/><stop offset=".65" stop-color="#060608"/><stop offset="1" stop-color="#2e2e33"/></linearGradient>
<linearGradient id="sticker" x1="0" x2=".35" y1="0" y2="1"><stop stop-color="#fff390"/><stop offset=".55" stop-color="#ffda24"/><stop offset="1" stop-color="#eead0a"/></linearGradient></defs>
<g transform="translate(150 150)"><circle r="148" fill="url(#face)" stroke="#55555a" stroke-width="1.2"/><circle r="145" fill="none" stroke="#000" stroke-width="2"/>
${grooves}${shine}<circle r="54" fill="#141415"/><circle r="48" fill="url(#sticker)"/>
<circle r="44" fill="none" stroke="#7b5c00" stroke-width=".65" opacity=".65"/>
<g transform="rotate(-23)" fill="#191715">
<path d="M-25-17h3v4h-3zm5-5h3v14h-3zm5 3h3v8h-3zm5-7h3v22h-3zm5 4h3v14h-3zm5-6h3v26H0zm5 9h3v8H5zm5-6h3v20h-3zm5 4h3v12h-3zm5 4h3v4h-3z"/>
<path d="M-18 16h36v2h-36zM-12 21h24v2h-24z"/></g><circle r="4" stroke="#ffe98b" fill="#080808"/></g></svg>`;
export const album = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96">
 <defs><linearGradient id="dusk" x1="0" y1="0" x2=".65" y2="1"><stop stop-color="#282457"/><stop offset=".53" stop-color="#9974cd"/><stop offset=".86" stop-color="#f2ad92"/><stop offset="1" stop-color="#f9d1a7"/></linearGradient></defs>
 <rect width="96" height="96" fill="url(#dusk)"/><circle cx="55" cy="47" r="22" fill="#ffdeb2"/><path fill="#33274e" d="M0 70L0 58H6V40H14V55H22V50H28V64H37V57H40V55H46V63H52V69H57V60H61V47H67V43H70V58H77V47H80V30H88V60H96V92Z"/>
 <path fill="#131225" d="M0 95V77H12V67H22V71H26V60H35V75H44V68H54V76H70V65H76V70H82V60H91V72H96V96H0"/>
 <path fill="#ffca96" d="M8 48h2v4H8zm22 18h2v2h-2zm0 5h2v2h-2zm54-36h2v4h-2zm0 6h2v4h-2zM19 71h2v3h-2zm45-17h2v3h-2zM49 71h2v2h-2zM72 69h2v3h-2z"/></svg>`;
