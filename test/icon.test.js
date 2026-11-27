'use strict';

var assert = require('node:assert/strict');
var fsPromises = require('node:fs/promises');
var path = require('node:path');
var test = require('node:test');
var zlib = require('node:zlib');
var forgeConfig = require('../forge.config');

var projectRoot = path.resolve(__dirname, '..');

function paethPredictor(left, above, upperLeft) {
    var estimate = left + above - upperLeft;
    var leftDistance = Math.abs(estimate - left);
    var aboveDistance = Math.abs(estimate - above);
    var upperLeftDistance = Math.abs(estimate - upperLeft);

    if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) {
        return left;
    }
    return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function readRgbaPng(png) {
    var offset = 8;
    var idat = [];
    var width = png.readUInt32BE(16);
    var height = png.readUInt32BE(20);
    var stride = width * 4;
    var rows = Buffer.alloc(stride * height);

    assert.equal(png[24], 8);
    assert.equal(png[25], 6);
    assert.equal(png[28], 0);

    while (offset < png.length) {
        var length = png.readUInt32BE(offset);
        var type = png.subarray(offset + 4, offset + 8).toString('ascii');
        if (type === 'IDAT') {
            idat.push(png.subarray(offset + 8, offset + 8 + length));
        }
        offset += length + 12;
    }

    var encoded = zlib.inflateSync(Buffer.concat(idat));
    for (var rowIndex = 0; rowIndex < height; rowIndex += 1) {
        var filter = encoded[rowIndex * (stride + 1)];
        var encodedRow = rowIndex * (stride + 1) + 1;
        var decodedRow = rowIndex * stride;
        for (var column = 0; column < stride; column += 1) {
            var raw = encoded[encodedRow + column];
            var left = column >= 4 ? rows[decodedRow + column - 4] : 0;
            var above = rowIndex > 0 ? rows[decodedRow + column - stride] : 0;
            var upperLeft = rowIndex > 0 && column >= 4 ? rows[decodedRow + column - stride - 4] : 0;
            var value = raw;

            if (filter === 1) {
                value += left;
            } else if (filter === 2) {
                value += above;
            } else if (filter === 3) {
                value += Math.floor((left + above) / 2);
            } else if (filter === 4) {
                value += paethPredictor(left, above, upperLeft);
            } else {
                assert.equal(filter, 0);
            }
            rows[decodedRow + column] = value & 255;
        }
    }

    return rows;
}

test('专属应用图标母版、生成资产与打包配置保持一致', async function () {
    var productMark = await fsPromises.readFile(path.join(projectRoot, 'src', 'renderer', 'assets', 'product-mark.png'));
    var png = await fsPromises.readFile(path.join(projectRoot, 'assets', 'app-icon.png'));
    var icns = await fsPromises.readFile(path.join(projectRoot, 'assets', 'app-icon.icns'));
    var html = await fsPromises.readFile(path.join(projectRoot, 'src', 'renderer', 'index.html'), 'utf8');
    var main = await fsPromises.readFile(path.join(projectRoot, 'src', 'main', 'index.js'), 'utf8');

    var pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];
    [productMark, png].forEach(function (asset) {
        assert.deepEqual(Array.from(asset.subarray(0, 8)), pngSignature);
        assert.equal(asset.readUInt32BE(16), 1024);
        assert.equal(asset.readUInt32BE(20), 1024);
    });
    var badgePixels = readRgbaPng(productMark);
    var appIconPixels = readRgbaPng(png);
    function pixel(pixels, x, y) {
        var offset = (y * 1024 + x) * 4;
        return Array.from(pixels.subarray(offset, offset + 4));
    }
    [badgePixels, appIconPixels].forEach(function (pixels) {
        [[0, 0], [1023, 0], [0, 1023], [1023, 1023], [50, 50], [512, 10]].forEach(function (point) {
            assert.equal(pixel(pixels, point[0], point[1])[3], 0);
        });
        assert.equal(pixel(pixels, 512, 512)[3], 255);
    });
    var upperPlate = pixel(appIconPixels, 512, 108);
    var lowerPlate = pixel(appIconPixels, 512, 915);
    [upperPlate, lowerPlate].forEach(function (point) {
        assert.equal(point[3], 255);
        assert.equal(point[0], point[1]);
        assert.equal(point[1], point[2]);
        assert.ok(point[0] >= 185 && point[0] <= 235);
    });
    assert.ok(upperPlate[0] > lowerPlate[0] + 20);
    assert.ok(pixel(appIconPixels, 512, 90)[0] > upperPlate[0]);
    assert.ok(pixel(appIconPixels, 512, 950)[3] > 0 && pixel(appIconPixels, 512, 950)[3] < 255);
    var colored = Array.from({ length: 1024 }, function (_, x) {
        return pixel(appIconPixels, x, 512);
    }).filter(function (point) {
        var rgb = point.slice(0, 3);
        return point[3] >= 128 && Math.max.apply(null, rgb) - Math.min.apply(null, rgb) >= 12;
    });
    var coverage = colored.length / 844;
    assert.ok(coverage >= 0.89 && coverage <= 0.91, '徽章可见宽度应占银灰底板约 90%，实测比例 ' + coverage);
    var center = pixel(appIconPixels, 512, 512);
    assert.ok(center[2] > center[0] + 20);
    assert.equal(icns.subarray(0, 4).toString('ascii'), 'icns');
    assert.equal(forgeConfig.packagerConfig.icon, path.join(projectRoot, 'assets', 'app-icon.icns'));
    assert.match(html, /<img src="assets\/product-mark\.png" alt="">/);
    assert.doesNotMatch(html, /assets\/app-icon\.png/);
    assert.match(main, /app\.dock\.setIcon\(appIconPath\)/);
});
