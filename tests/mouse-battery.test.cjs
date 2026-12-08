const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

class Actor {
    constructor(properties = {}) {
        Object.assign(this, properties);
        this.children = [];
        this.visible = true;
    }
    add_child(child) {
        assert.ok(!child.parent);
        this.children.push(child);
        child.parent = this;
    }
    remove_child(child) {
        assert.equal(child.parent, this);
        this.children.splice(this.children.indexOf(child), 1);
        child.parent = null;
    }
    get_parent() { return this.parent; }
    get_style() { return this.style ?? null; }
    set_style(style) { this.style = style; }
    remove_style_class_name() { this.style_class = ''; }
    connect() { return 1; }
    disconnect() {}
    show() { this.visible = true; }
    destroy() { this.destroyed = true; }
}

const source = fs.readFileSync(path.join(__dirname, '../extension.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '')
    .replace('export default class', 'class');
const context = vm.createContext({
    console, TextDecoder,
    Clutter: {Orientation: {VERTICAL: 1}, ActorAlign: {CENTER: 1}},
    St: {BoxLayout: Actor, Label: Actor, Icon: Actor},
    Extension: class {},
    Gio: {
        DBusProxy: {makeProxyWrapper() {}},
        FileQueryInfoFlags: {NONE: 0},
        File: {new_for_path(root) {
            const names = fs.readdirSync(root);
            let index = 0;
            return {enumerate_children() {
                return {
                    next_file() {
                        const name = names[index++];
                        return name ? {get_name: () => name} : null;
                    },
                    close() {},
                };
            }};
        }},
    },
    GLib: {
        build_filenamev: parts => path.join(...parts),
        file_get_contents: filename => [true, fs.readFileSync(filename)],
    },
});
vm.runInContext(`${source}\nthis.api = {getMx4Battery, MouseBatterySections};`, context);
const {getMx4Battery, MouseBatterySections} = context.api;

test('battery discovery follows changing connection names and rejects invalid readings', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mx4-test-'));
    const write = (name, model, extra) => {
        fs.mkdirSync(path.join(root, name), {recursive: true});
        fs.writeFileSync(path.join(root, name, 'uevent'),
            `POWER_SUPPLY_MODEL_NAME=${model}\n${extra}\n`);
    };
    try {
        write('a-old-bluetooth', 'MX Master 4 Special Edition',
            'POWER_SUPPLY_ONLINE=0\nPOWER_SUPPLY_CAPACITY=90');
        write('b-other-mouse', 'MX Master 3', 'POWER_SUPPLY_CAPACITY=80');
        write('c-receiver-slot-2', 'MX Master 4',
            'POWER_SUPPLY_PRESENT=1\nPOWER_SUPPLY_CAPACITY=50');
        assert.equal(getMx4Battery(root)?.percentage, 50);
        fs.rmSync(path.join(root, 'c-receiver-slot-2'), {recursive: true});
        write('d-new-bluetooth', 'MX Master 4 Developer Edition',
            'POWER_SUPPLY_ONLINE=1\nPOWER_SUPPLY_CAPACITY=49.6');
        assert.equal(getMx4Battery(root)?.percentage, 50);
        for (const invalid of ['', 'unknown', '-1', '101']) {
            write('d-new-bluetooth', 'MX Master 4 Developer Edition',
                `POWER_SUPPLY_ONLINE=1\nPOWER_SUPPLY_CAPACITY=${invalid}`);
            assert.equal(getMx4Battery(root), null);
        }
        write('d-new-bluetooth', 'MX Master 4 Special Edition',
            'POWER_SUPPLY_ONLINE=1\nPOWER_SUPPLY_CAPACITY=0');
        assert.equal(getMx4Battery(root)?.percentage, 0);
    } finally {
        fs.rmSync(root, {recursive: true});
    }
});

test('separate frames place the mouse above the PC and restore the OSD on reuse and disable', () => {
    let battery = {percentage: 50};
    const model = {getBattery: () => battery};
    const sections = new MouseBatterySections({}, model);
    const window = new Actor();
    window._hbox = new Actor({style_class: 'osd-window custom', style: 'color: red;'});
    window._icon = {gicon: {get_names: () => ['battery-full-symbolic']}};
    window.add_child(window._hbox);
    sections.update(window);
    assert.equal(window.children.length, 1);
    const stack = window.children[0];
    assert.ok(!stack.style_class);
    assert.equal(stack.style, 'spacing: 8px;');
    assert.equal(stack.children.length, 2);
    assert.equal(stack.children[0].style_class, 'osd-window');
    assert.equal(stack.children[0].style, 'margin-bottom: 0;');
    assert.equal(stack.children[1], window._hbox);
    assert.equal(window._hbox.style_class, 'osd-window custom');
    assert.equal(window._hbox.style, 'color: red;');
    assert.equal(stack.children[0].children[1].text, '50% · MX Master 4');
    sections.update(window);
    assert.equal(window.children[0], stack);
    window._icon.gicon = {get_names: () => ['audio-volume-high-symbolic']};
    sections.update(window);
    assert.equal(window.children[0], window._hbox);
    assert.equal(window._hbox.style_class, 'osd-window custom');
    assert.equal(window._hbox.style, 'color: red;');
    assert.ok(stack.destroyed);
    window._icon.gicon = {get_names: () => ['battery-full-symbolic']};
    sections.update(window);
    battery = null;
    sections.update(window);
    assert.equal(window.children[0], window._hbox);
    battery = {percentage: 0};
    sections.update(window);
    sections.destroy();
    assert.equal(window.children[0], window._hbox);
    assert.equal(window._hbox.style_class, 'osd-window custom');
});
