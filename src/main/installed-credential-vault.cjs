'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { constants } = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createCipheriv, createDecipheriv, createHash, randomBytes } = require('node:crypto');
const { writeJson } = require('./local-config');

const run = promisify(execFile);
const maxBytes = 256 * 1024;
const hash = value => createHash('sha256').update(value).digest('hex');
const validReference = value => typeof value === 'string' && /^[a-z][a-z0-9-]{2,128}$/.test(value);

/** 公开配置只持有引用。历史安装的凭据与工作台的数据加密密钥相互独立。 */
class InstalledCredentialVault {
    constructor(dataPath, { standalone = false, runCommand = run, spawnCommand = spawn } = {}) {
        this.root = path.join(dataPath, 'installed-capability-credentials');
        this.account = hash(this.root);
        this.service = standalone ? 'Agent Capabilities installed credentials' : 'Agent Workbench installed capability credentials';
        this.run = runCommand;
        this.spawn = spawnCommand;
    }

    async directory(create = false) {
        if (create) { await fs.mkdir(this.root, { recursive: true, mode: 0o700 }); }
        const stat = await fs.lstat(this.root);
        if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid() ||
            await fs.realpath(this.root) !== this.root) {
            throw new Error('独立能力凭据目录不可用');
        }
    }

    label(reference) {
        if (!validReference(reference)) { throw new Error('独立能力凭据引用无效'); }
        return reference;
    }

    async obtainKey() {
        const { stdout } = await this.run('/usr/bin/security',
            ['find-generic-password', '-a', this.account, '-s', this.service, '-w'],
            { encoding: 'utf8', timeout: 10000, maxBuffer: 4096 });
        const key = stdout.trim();
        if (!/^[A-Fa-f0-9]{64}$/.test(key)) { throw new Error('独立能力凭据密钥无效'); }
        return Buffer.from(key, 'hex');
    }

    async initializeKey() {
        const key = randomBytes(32);
        // security -i 从标准输入接收指令，令牌及密钥不进入进程参数或环境变量。
        const command = 'add-generic-password -a ' + this.account + ' -s "' + this.service +
            '" -w ' + key.toString('hex') + '\n';
        const child = this.spawn('/usr/bin/security', ['-i'], { stdio: ['pipe', 'ignore', 'ignore'] });
        child.stdin.on('error', () => {});
        const result = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => child.kill('SIGKILL'), 10000);
            child.once('error', error => { clearTimeout(timeout); reject(error); });
            child.once('close', code => {
                clearTimeout(timeout);
                if (code === 0) { resolve(); }
                else { reject(new Error('无法在系统钥匙串保存独立能力凭据')); }
            });
        });
        child.stdin.end(command);
        await result;
        return this.obtainKey();
    }

    async key(create = false) {
        if (process.platform !== 'darwin') { throw new Error('当前平台不支持独立能力的系统钥匙串凭据'); }
        try { return await this.obtainKey(); }
        catch (error) {
            // 44 是 security(1) 对 errSecItemNotFound 的进程退出码。锁定或无权访问不能覆盖。
            if (!create || error.code !== 44) { throw new Error('无法读取独立能力的系统钥匙串凭据'); }
        }
        return this.lock('vault-key', async () => {
            try { return await this.obtainKey(); }
            catch (error) {
                if (error.code !== 44) { throw new Error('无法读取独立能力的系统钥匙串凭据'); }
                return this.initializeKey();
            }
        });
    }

    async read(reference) {
        const file = path.join(this.root, this.label(reference) + '.enc.json');
        let handle;
        try {
            await this.directory();
            handle = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        } catch (error) {
            if (error.code === 'ENOENT') { return null; }
            throw error;
        }
        try {
            const stat = await handle.stat();
            if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.getuid() || stat.size > maxBytes) {
                throw new Error();
            }
            const bytes = Buffer.alloc(stat.size + 1);
            let offset = 0;
            while (offset < bytes.length) {
                const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
                if (!bytesRead) { break; }
                offset += bytesRead;
            }
            if (offset !== stat.size) { throw new Error(); }
            const record = JSON.parse(bytes.toString('utf8', 0, offset));
            const decipher = createDecipheriv('aes-256-gcm', await this.key(), Buffer.from(record.iv, 'hex'));
            decipher.setAAD(Buffer.from(reference));
            decipher.setAuthTag(Buffer.from(record.tag, 'hex'));
            return JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.payload, 'base64')), decipher.final()]).toString('utf8'));
        } catch { throw new Error('独立能力凭据无法解锁，请在工作台核对系统钥匙串'); }
        finally { await handle.close(); }
    }

    async write(reference, value) {
        const file = path.join(this.root, this.label(reference) + '.enc.json');
        await this.directory(true);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', await this.key(true), iv);
        cipher.setAAD(Buffer.from(reference));
        const payload = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
        if (payload.length > maxBytes / 2) { throw new Error('独立能力凭据超出大小限制'); }
        await writeJson(file, { iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), payload: payload.toString('base64') });
    }

    async lock(reference, action) {
        await this.directory(true);
        const file = path.join(this.root, this.label(reference) + '.lock');
        const child = this.spawn('/usr/bin/lockf', ['-k', '-t', '10', file, '/bin/cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
        child.stdin.on('error', () => {});
        const closed = new Promise(resolve => child.once('close', resolve));
        try {
            await new Promise((resolve, reject) => {
                const unavailable = () => reject(new Error('独立能力凭据正在使用，请稍后重试'));
                child.once('error', unavailable);
                child.once('close', unavailable);
                child.stdout.once('data', resolve);
                child.stdin.write('ready');
            });
            return await action();
        } finally {
            child.stdin.end();
            await closed;
        }
    }
}

module.exports = { InstalledCredentialVault };
