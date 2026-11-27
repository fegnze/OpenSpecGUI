'use strict';

var fs = require('node:fs/promises');
var path = require('node:path');
var electron = require('electron');

var sourcePath = path.resolve(process.argv[2]);
var targetPath = path.resolve(process.argv[3]);

async function drawIcon(source) {
    var badge = new Image();
    badge.src = source;
    await badge.decode();

    var canvas = document.getElementById('icon');
    var context = canvas.getContext('2d');
    var plate = context.createLinearGradient(0, 90, 0, 934);
    plate.addColorStop(0, '#e4e4e4');
    plate.addColorStop(1, '#bfbfbf');
    var rim = context.createLinearGradient(0, 90, 0, 934);
    rim.addColorStop(0, '#ffffff');
    rim.addColorStop(0.35, '#e9e9e9');
    rim.addColorStop(1, '#d9d9d9');

    context.beginPath();
    context.roundRect(90, 90, 844, 844, 209);
    context.save();
    context.shadowColor = 'rgba(0, 0, 0, 0.26)';
    context.shadowBlur = 30;
    context.shadowOffsetY = 14;
    context.fillStyle = plate;
    context.fill();
    context.restore();

    context.lineWidth = 8;
    context.strokeStyle = rim;
    context.stroke();

    context.imageSmoothingQuality = 'high';
    context.drawImage(badge, 88, 84, 852, 852);
    return canvas.toDataURL('image/png');
}

async function render() {
    var source = await fs.readFile(sourcePath);
    var dataUrl = 'data:image/png;base64,' + source.toString('base64');
    var window = new electron.BrowserWindow({ show: false, webPreferences: { sandbox: true } });
    try {
        await window.loadURL('data:text/html,<canvas id="icon" width="1024" height="1024"></canvas>');
        var result = await window.webContents.executeJavaScript(
            '(' + drawIcon.toString() + ')(' + JSON.stringify(dataUrl) + ')'
        );
        await fs.writeFile(targetPath, Buffer.from(result.split(',')[1], 'base64'));
    } finally {
        window.destroy();
    }
}

electron.app.disableHardwareAcceleration();
electron.app.whenReady().then(render).then(function () {
    electron.app.quit();
}).catch(function (error) {
    console.error(error);
    electron.app.exit(1);
});
