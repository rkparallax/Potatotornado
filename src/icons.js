"use strict";
/* Small line icons for map boxes (24×24, drawn with the box's ink colour). Original drawings for this project. */
const ICONS = {
  modem:     '<rect x="3" y="9" width="18" height="8" rx="1.5"/><path d="M7 13h.01M10 13h.01M13 13h.01"/><path d="M8 9 6 4M16 9l2-5"/>',
  router:    '<rect x="3" y="12" width="18" height="7" rx="1.5"/><path d="M7 15.5h.01M10 15.5h.01"/><path d="M7 12V6M17 12V6"/><path d="M14 15.5h4"/>',
  switch:    '<rect x="2.5" y="8" width="19" height="8" rx="1.5"/><path d="M5.5 11h2v2h-2zM9.5 11h2v2h-2zM13.5 11h2v2h-2zM17.5 11h1"/>',
  unmanaged: '<rect x="2.5" y="8" width="19" height="8" rx="1.5" stroke-dasharray="3 2"/><path d="M5.5 11h2v2h-2zM9.5 11h2v2h-2zM13.5 11h2v2h-2z"/>',
  ap:        '<circle cx="12" cy="16" r="2.2"/><path d="M8.2 12.4a5.4 5.4 0 0 1 7.6 0M5.4 9.6a9.4 9.4 0 0 1 13.2 0"/><path d="M8 21h8"/>',
  cloud:     '<path d="M7 18h10a4 4 0 0 0 .6-7.95A5.5 5.5 0 0 0 7.1 9.1 4.5 4.5 0 0 0 7 18z"/><path d="M10 14.5a3 3 0 0 1 4 0"/>',
  device:    '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M9 20h6M12 16v4"/>',
  pc:        '<rect x="2.5" y="5" width="12" height="9" rx="1"/><path d="M6 18h5M8.5 14v4"/><rect x="16.5" y="4" width="5" height="16" rx="1"/><path d="M19 8h.01"/>',
  laptop:    '<rect x="5" y="5" width="14" height="10" rx="1"/><path d="M2.5 18.5h19l-2-3.5h-15z"/>',
  phone:     '<rect x="7.5" y="2.5" width="9" height="19" rx="2"/><path d="M11 18.5h2"/>',
  tablet:    '<rect x="4.5" y="3" width="15" height="18" rx="2"/><path d="M11 18h2"/>',
  tv:        '<rect x="2.5" y="4.5" width="19" height="12" rx="1.5"/><path d="M8 20.5h8M12 16.5v4"/>',
  console:   '<path d="M7 8h10a4 4 0 0 1 4 4.3l-.4 3.5a2.6 2.6 0 0 1-4.5 1.4L14.5 15h-5l-1.6 2.2a2.6 2.6 0 0 1-4.5-1.4L3 12.3A4 4 0 0 1 7 8z"/><path d="M7.5 11v3M6 12.5h3M15.5 12h.01M17.5 13.5h.01"/>',
  camera:    '<rect x="3" y="7" width="13" height="9" rx="1.5"/><path d="m16 10 5-2.5v8L16 13"/><path d="M6 20h7M9.5 16v4"/>',
  printer:   '<path d="M7 9V3.5h10V9"/><rect x="3" y="9" width="18" height="8" rx="1.5"/><path d="M7 14h10v6.5H7z"/>',
  smart:     '<path d="M9 18h6M10 21h4"/><path d="M12 3a6 6 0 0 0-3.5 10.9c.6.4 1 1.1 1 1.8V16h5v-.3c0-.7.4-1.4 1-1.8A6 6 0 0 0 12 3z"/>',
  room:      '<path d="M3.5 11 12 4l8.5 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
  other:     '<rect x="3.5" y="3.5" width="17" height="17" rx="2"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>',
  note:      '<path d="M5 3.5h10l4 4v13H5z"/><path d="M15 3.5v4h4M8 12h8M8 15.5h6"/>'
};
const OTHER_TYPES = [["pc", "PC"], ["laptop", "Laptop"], ["phone", "Phone"], ["tablet", "Tablet"], ["tv", "TV"], ["console", "Game console"], ["camera", "Camera"], ["printer", "Printer"], ["smart", "Smart-home device"], ["other", "Other (type your own)"]];
const NOTE_ICONS = [["switch", "Switch"], ["ap", "Access point"], ["router", "Router"], ["room", "Room or area"], ["device", "Device"], ["", "None"]];
function iconSvg(name, size, x, y){
  const p = ICONS[name]; if (!p) return "";
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
}
function iconHtml(name, size = 18){
  const p = ICONS[name]; if (!p) return "";
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-4px">${p}</svg>`;
}
