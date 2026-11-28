/**
 * クラス・コース初期設定移行スクリプト
 * 初期設定（1-1〜1-7 / 2-1〜2-7 / 3-1〜3-8）
 * 以外のクラス・コースを考査参照をCASCADEして削除し、初期設定を補完する。
 * クラス・コース名は学校固有の自由文字列（「1-1A」のような系・コース表記）で運用できる。
 * このスクリプトの初期設定は標準的な学年-組番号だけを持つ。
 */
import { query, ensureSchema } from '../config/database.js';
import basicinfoModel from '../src/models/basicinfo.model.js';

// スキーマ適用（import時自動適用の非同期完了待ち）を先に済ませ、初期データの差し込み順序を固定する
await ensureSchema();

// 標準的な学年-組番号（1-1〜3-8）に対応する内部ID定義
const DEFAULTS = [];
for (let g = 1; g <= 3; g += 1) {
  const max = g === 3 ? 8 : 7;
  for (let n = 1; n <= max; n += 1) DEFAULTS.push({ id: `${g}-${n}`, grade: g, num: n, name: `${g}-${n}` });
}

const keep = new Set(DEFAULTS.map((d) => d.name));

// 1. 初期設定以外のクラス・コースを削除（考査コマ・監督割・プラン・開講設定をCASCADE）
const rows = (await query('SELECT id, name FROM classes')).rows;
const removed = rows.filter((r) => !keep.has(String(r.name)));
for (const r of removed) {
  const cascaded = await basicinfoModel.deleteClass(r.id);
  await query('DELETE FROM exam_room_assignments WHERE class_id = ?', [r.id]);
  console.log(`removed: ${r.name} (${r.id}) cascaded=${JSON.stringify(cascaded)}`);
}

// 2. 初期設定を補完（既存IDは名称・学年・クラス番号を更新）
for (const d of DEFAULTS) {
  await basicinfoModel.createClass({ id: d.id, grade: d.grade, class_num: d.num, name: d.name, short_name: d.name, updated_by: 'system' });
}

const after = (await query('SELECT id, grade, class_num, name FROM classes ORDER BY grade ASC, class_num ASC, id ASC')).rows;
console.log('classes now:', after.map((r) => r.name).join(','));
process.exit(0);
