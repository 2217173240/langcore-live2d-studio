import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { computeEyeAndGazeParams } from 'banana-live2d-player/tracking';
import ts from 'typescript';

test('Pet enables eye compensation for both background telemetry and rendered frames', () => {
  const source = readFileSync(new URL('../src/PetApp.tsx', import.meta.url), 'utf8');
  const app = ts.createSourceFile('PetApp.tsx', source, ts.ScriptTarget.Latest, true);
  const paths = new Set();
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'step' && node.expression.expression.getText(app) === 'trackerRef.current') {
      const options = node.arguments[1];
      assert.ok(options && ts.isObjectLiteralExpression(options), 'Expected Pet tracker options');
      const flag = options.properties.findLast(p =>
        ts.isSpreadAssignment(p) || p.name?.text === 'petEyeCompensation'
      );
      assert.equal(flag?.initializer?.kind, ts.SyntaxKind.TrueKeyword, 'Pet tracker must enable eye compensation');
      for (let parent = node.parent; parent; parent = parent.parent) {
        if (ts.isCallExpression(parent) && parent.expression.name?.text === 'setInterval') paths.add('telemetry');
        if (ts.isPropertyAssignment(parent) && parent.name.text === 'onFrame') paths.add('render');
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(app);
  assert.deepEqual(paths, new Set(['telemetry', 'render']));
});

test('the installed player keeps a downward-looking Pet alert and mirrors horizontal gaze', () => {
  const pose = {
    blinkL: 0.26, blinkR: 0.27, wideL: 0, wideR: 0,
    lookOutL: 0, lookInL: 0.6, lookOutR: 0.6, lookInR: 0,
    lookUp: 0, lookDown: 0.5, eyeSensitivity: 1.15, petMode: true,
  };
  for (const mirror of [false, true]) {
    const { eyeLOpen, eyeROpen, gazeX, gazeY } = computeEyeAndGazeParams({ ...pose, mirror });
    assert.ok(eyeLOpen >= 0.92 && eyeROpen >= 0.92);
    assert.ok(Math.abs(gazeY) <= 0.35);
    assert.ok(mirror ? gazeX > 0.5 : gazeX < -0.5);
  }
});
