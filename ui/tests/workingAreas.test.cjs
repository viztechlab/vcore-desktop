const { buildSync } = require('esbuild');
const assert = require('node:assert/strict');
const path = require('node:path');
const entry =
  "export * from './office-building'; export * from './area-design-tools'; export * from './working-area-io';export * from './design';";
const js = buildSync({
  stdin: { contents: entry, resolveDir: path.join(__dirname, '../src/areas'), loader: 'ts' },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
}).outputFiles[0].text;
const exp = {};
new Function('module', js)(exp);
const area = exp.exports;
const png =
  'data:image/png;base64,' +
  require('node:fs').readFileSync(path.join(__dirname, '../public/sprites/rooms.png')).toString('base64');
const src = '/sprites/custom/extra.png';
const sheet = { name: 'Art', src, cols: 17, rows: 23, png };
const tiles = Array.from({ length: 8 }, () => Array(8).fill(null));
tiles[0][0] = { spriteSrc: src, spriteCol: 0, spriteRow: 1 };
const layout = {
  cols: 8,
  rows: 8,
  layers: [{ id: 'a', name: 'Art', order: 1, spriteSrc: src, tiles }],
  sheets: [sheet],
  zoneTiles: [{ x: 2, y: 2, zone: 'work', facing: 'down' }],
  avatarLayerOrder: 2,
};
const parsed = area.parseLayoutFile(area.serializeLayoutFile(layout));
assert.deepEqual(parsed.sheets, [sheet]);
assert.throws(() => area.parseLayoutFile(area.serializeLayoutFile({ ...layout, sheets: [] })));
assert.throws(() =>
  area.parseLayoutFile(
    area.serializeLayoutFile({ ...layout, sheets: [{ ...sheet, png: 'https://example.com/a.png' }] }),
  ),
);
const single = area.customLayoutToScene(parsed);
const plan = area.standardPlan(0, 5);
const root = area.assemble([area.buildFloor(plan), single]);
const result = area.parseWorkingAreaFile(
  area.serializeWorkingAreaFile({ code: 'LEVELS', name: 'Levels', scene: root, slots: [], isDefault: false }),
);
assert.equal(area.capacity(result.scene), 6);
assert.equal(result.scene.upperFloors[0].customLayout.sheets[0].png, png);
const session = area.createDraft(plan);
const tools = area.buildAreaTools(session);
const run = (name, args) => {
  const result = JSON.parse(tools.find((t) => t.name === name).run(args));
  assert.equal(result.ok, true, result.error);
  return result;
};
run('area_layout', { plan: 'zen', seats: 4 });
assert.equal(area.preview(session).plan.seats, 4);
run('area_style', { theme: 'midnight' });
assert.equal(area.preview(session).plan.theme, 'midnight');
assert.equal(area.undoDraft(session).plan.theme, plan.theme);
run('area_from_preset', { preset: 'loft', seats: 4 });
assert.ok(area.preview(session).scene.agentSlots.length);
run('area_validate', {});
console.log('Sprite import/export, multi-floor capacity, free drawing, style, validation and undo passed.');
