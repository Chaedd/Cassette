'use strict';

// Convertit build/icon.svg en build/icon.png (512 px) : `npx electron scripts/make-icon.js`
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'build');
const svg = fs.readFileSync(path.join(dir, 'icon.svg'), 'utf8');

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  win.webContents.setZoomFactor(1);
  const html = `<html><body style="margin:0;background:transparent">${svg.replace('<svg ', '<svg width="512" height="512" ')}</body></html>`;
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  const png = img.resize({ width: 512, height: 512 });
  fs.writeFileSync(path.join(dir, 'icon.png'), png.toPNG()); // installeur + .exe
  fs.writeFileSync(path.join(__dirname, '..', 'src', 'renderer', 'icon.png'), png.resize({ width: 256, height: 256 }).toPNG()); // fenêtre
  const alpha = png.toBitmap()[3]; // BGRA : transparence du coin haut-gauche
  console.log(`build/icon.png et src/renderer/icon.png écrits (coin transparent : ${alpha === 0 ? 'oui' : 'non'})`);
  app.quit();
});
