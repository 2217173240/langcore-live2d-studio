import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest

from batch_split import Image, PROMPTS, place, request_dir

if Image is not None:
    from check_rear_hair import inspect_rear_hair

ROOT = Path(__file__).resolve().parents[2]
PACK = ROOT / 'public/model'
CLI = Path(__file__).with_name('check_rear_hair.py')


def sheet(rig, name):
    part = next(p for p in rig['parts'] if p['id'] == name)
    # Supersampled textures occupy the logical rectangle declared by the rig.
    b = part['bounds']
    with Image.open(ROOT / 'public' / part['src']) as cropped:
        return place(cropped, (b['x'], b['y'], b['w'], b['h']), (rig['canvasWidth'], rig['canvasHeight']))


class RearHairTests(unittest.TestCase):
    @unittest.skipUnless(Image is not None, 'OpenCV, Pillow and NumPy are required for rear-hair QA')
    def test_registered_sheets(self):
        # Keep coverage for supersampled layers when the full artwork is installed.
        hd = ROOT / 'public/characters/ai-gpt'
        pack = hd if (hd/'rig.json').is_file() else PACK
        rig = json.loads((pack/'rig.json').read_text(encoding='utf-8'))

        face = sheet(rig, 'face_base')
        rear = sheet(rig, 'back_hair')
        fringe = sheet(rig, 'hair_bangs')
        with TemporaryDirectory() as directory:
            qa = Path(directory)
            # Real bangs have a face-shaped opening and cannot serve as rear hair on their own.
            _, bad = inspect_rear_hair(fringe, face, qa)
            self.assertEqual(bad['status'], 'repair')
            _, fixed = inspect_rear_hair(fringe, face, qa, rear)
            self.assertEqual(fixed['missing_before_insert'], bad['missing_pixels'])
            self.assertEqual(fixed['missing_pixels'], 0)
            same, good = inspect_rear_hair(rear, face, qa, fringe)
            self.assertEqual(good['status'], 'review')
            self.assertEqual(good['missing_before_insert'], 0)
            self.assertEqual(same.tobytes(), rear.tobytes())
            self.assertEqual(json.loads((qa/'rear_hair.json').read_text()), good)
            with Image.open(qa/'rear_hair.png') as preview:
                preview.verify()
            with self.assertRaises(ValueError):
                inspect_rear_hair(rear, face.convert('RGB'), qa)

    @unittest.skipUnless(Image is not None, 'OpenCV, Pillow and NumPy are required for rear-hair QA')
    def test_cli_distinguishes_coverage_gaps_from_unusable_inputs(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            rig = json.loads((PACK / 'rig.json').read_text(encoding='utf-8'))
            for name in ('face_base', 'back_hair', 'hair_bangs'):
                sheet(rig, name).save(root / f'{name}.png')
            face = root / 'face_base.png'
            for source, expected in [('back_hair', 0), ('hair_bangs', 1), ('cropped', 2), ('missing', 2)]:
                back = PACK / 'parts/back_hair.png' if source == 'cropped' else root / f'{source}.png'
                out = root / source
                result = subprocess.run([sys.executable, '-B', CLI, back, face, out], capture_output=True, text=True)
                self.assertEqual(result.returncode, expected, result.stderr)
                report = out / 'rear_hair.json'
                if expected == 2:
                    self.assertFalse(report.exists())
                else:
                    data = json.loads(report.read_text())
                    self.assertEqual(json.loads(result.stdout), data)
                    self.assertEqual(data['missing_pixels'] > 0, expected == 1)

    def test_request_identity(self):
        png = (PACK/'avatar.png').read_bytes()
        other = (PACK/'parts/back_hair.png').read_bytes()
        base = request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 6)
        self.assertEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, other, PROMPTS['p1_body'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p3_hair'], '1:1', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '3:4', 6))
        self.assertNotEqual(base, request_dir(PACK, png, PROMPTS['p1_body'], '1:1', 5))


if __name__ == '__main__':
    unittest.main()
