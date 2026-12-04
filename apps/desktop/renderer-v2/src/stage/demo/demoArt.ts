/**
 * Demo pictures for image / scene / app cards, drawn on a canvas (no files, no network). In the app these are the
 * real outputs (Image Studio renders, Workshop scene previews, window screenshots).
 */
function canvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  return [c, c.getContext('2d')!];
}

/** A garden-party poster draft: dusk sky, string lights, title. `variant` changes palette and layout. */
export function posterArt(variant: number): string {
  const [c, g] = canvas(480, 300);
  const skies = [['#1b1446', '#e2607a', '#ffc07a'], ['#0c2a3a', '#3fa7a0', '#f4e3a1'], ['#2a0f2f', '#8a3b8f', '#ffb36b'], ['#10213f', '#4b6fd6', '#ffd3e0']];
  const [a, b, d] = skies[variant % skies.length];
  const sky = g.createLinearGradient(0, 0, 0, 300); sky.addColorStop(0, a); sky.addColorStop(0.6, b); sky.addColorStop(1, d);
  g.fillStyle = sky; g.fillRect(0, 0, 480, 300);
  // Hills and trees.
  g.fillStyle = 'rgba(10,12,30,.85)';
  g.beginPath(); g.moveTo(0, 230); for (let x = 0; x <= 480; x += 20) g.lineTo(x, 225 - Math.sin(x / 60 + variant) * 18); g.lineTo(480, 300); g.lineTo(0, 300); g.fill();
  for (let i = 0; i < 6; i++) { const x = 30 + i * 85 + (variant * 13) % 40; g.beginPath(); g.ellipse(x, 205 - (i % 2) * 12, 26, 38, 0, 0, Math.PI * 2); g.fill(); g.fillRect(x - 3, 220, 6, 30); }
  // String lights.
  for (let s = 0; s < 2; s++) {
    g.strokeStyle = 'rgba(0,0,0,.5)'; g.lineWidth = 1.2; g.beginPath();
    for (let x = 0; x <= 480; x += 8) { const y = 40 + s * 34 + Math.pow((x - 240) / 240, 2) * -26 + 26; if (x === 0) g.moveTo(x, y); else g.lineTo(x, y); } g.stroke();
    for (let x = 16; x < 480; x += 32) {
      const y = 40 + s * 34 + Math.pow((x - 240) / 240, 2) * -26 + 30;
      const glow = g.createRadialGradient(x, y, 0, x, y, 12); glow.addColorStop(0, 'rgba(255,230,160,1)'); glow.addColorStop(1, 'rgba(255,200,120,0)');
      g.fillStyle = glow; g.fillRect(x - 12, y - 12, 24, 24);
    }
  }
  g.fillStyle = '#fff6e8'; g.textAlign = variant % 2 ? 'left' : 'center';
  const tx = variant % 2 ? 30 : 240;
  g.font = '600 38px "Segoe UI", sans-serif'; g.fillText('Garden Party', tx, 150);
  g.font = '400 16px "Segoe UI", sans-serif'; g.fillStyle = 'rgba(255,246,232,.85)'; g.fillText('Saturday · 6 pm · bring a friend', tx, 176);
  return c.toDataURL('image/jpeg', 0.85);
}

/** A 3D-ish living-room preview (perspective room, sofa, lamp, window light). */
export function sceneArt(): string {
  const [c, g] = canvas(480, 300);
  const wall = g.createLinearGradient(0, 0, 0, 200); wall.addColorStop(0, '#2b2f3a'); wall.addColorStop(1, '#3d4250');
  g.fillStyle = wall; g.fillRect(0, 0, 480, 300);
  // Floor in perspective.
  g.fillStyle = '#5b4632'; g.beginPath(); g.moveTo(0, 300); g.lineTo(90, 190); g.lineTo(390, 190); g.lineTo(480, 300); g.fill();
  g.strokeStyle = 'rgba(0,0,0,.18)'; for (let i = 0; i < 10; i++) { g.beginPath(); g.moveTo(90 + i * 33, 190); g.lineTo(-20 + i * 56, 300); g.stroke(); }
  // Side walls.
  g.fillStyle = '#353946'; g.beginPath(); g.moveTo(0, 0); g.lineTo(90, 40); g.lineTo(90, 190); g.lineTo(0, 300); g.fill();
  g.fillStyle = '#323642'; g.beginPath(); g.moveTo(480, 0); g.lineTo(390, 40); g.lineTo(390, 190); g.lineTo(480, 300); g.fill();
  // Window with light.
  g.fillStyle = '#a8d4ff'; g.fillRect(250, 70, 90, 70);
  const beam = g.createLinearGradient(260, 140, 200, 300); beam.addColorStop(0, 'rgba(255,240,200,.35)'); beam.addColorStop(1, 'rgba(255,240,200,0)');
  g.fillStyle = beam; g.beginPath(); g.moveTo(250, 140); g.lineTo(340, 140); g.lineTo(300, 300); g.lineTo(150, 300); g.fill();
  // Sofa (the new one: teal).
  g.fillStyle = '#1f7f86'; g.fillRect(120, 180, 170, 40); g.fillStyle = '#239098'; g.fillRect(120, 150, 170, 34);
  g.fillStyle = '#1a6c72'; g.fillRect(110, 160, 18, 62); g.fillRect(282, 160, 18, 62);
  // Lamp.
  g.strokeStyle = '#c9c9c9'; g.lineWidth = 3; g.beginPath(); g.moveTo(340, 225); g.lineTo(340, 120); g.stroke();
  g.fillStyle = '#ffe3a3'; g.beginPath(); g.moveTo(322, 120); g.lineTo(358, 120); g.lineTo(350, 100); g.lineTo(330, 100); g.fill();
  const lamp = g.createRadialGradient(340, 125, 0, 340, 125, 80); lamp.addColorStop(0, 'rgba(255,220,150,.35)'); lamp.addColorStop(1, 'rgba(255,220,150,0)');
  g.fillStyle = lamp; g.fillRect(260, 45, 160, 160);
  // Rug.
  g.fillStyle = 'rgba(220,200,170,.55)'; g.beginPath(); g.ellipse(210, 255, 120, 26, 0, 0, Math.PI * 2); g.fill();
  return c.toDataURL('image/jpeg', 0.85);
}

/** A tiny "window" screenshot: title bar + spreadsheet rows, with one new row highlighted. */
export function spreadsheetArt(): string {
  const [c, g] = canvas(480, 220);
  g.fillStyle = '#f3f4f6'; g.fillRect(0, 0, 480, 220);
  g.fillStyle = '#1d6f42'; g.fillRect(0, 0, 480, 26); g.fillStyle = '#fff'; g.font = '12px "Segoe UI", sans-serif'; g.fillText('Budget.xlsx - Excel', 10, 17);
  const rows = [['Month', 'Item', 'Amount'], ['Dec', 'Rent', '1,250.00'], ['Dec', 'Internet', '39.99'], ['Dec', 'Phone', '24.50'], ['Dec', 'Electricity', '84.20']];
  rows.forEach((r, i) => {
    const y = 34 + i * 30;
    if (i === rows.length - 1) { g.fillStyle = 'rgba(92,200,255,.35)'; g.fillRect(0, y - 2, 480, 28); }
    g.fillStyle = i === 0 ? '#111' : '#333'; g.font = `${i === 0 ? '600 ' : ''}13px "Segoe UI", sans-serif`;
    g.fillText(r[0], 14, y + 17); g.fillText(r[1], 120, y + 17); g.textAlign = 'right'; g.fillText(r[2], 460, y + 17); g.textAlign = 'left';
    g.strokeStyle = '#d6d9de'; g.beginPath(); g.moveTo(0, y + 26); g.lineTo(480, y + 26); g.stroke();
  });
  return c.toDataURL('image/png');
}
