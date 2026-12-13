// 医療費記録まわりの共通ロジック（画面とAPIの両方から使う。DBには触らない）

// 家計簿でこのカテゴリを選ぶと、医療費記録の入力欄が追加で出る
export const MEDICAL_CATEGORY = '医療費';

export const VISIT_TYPES = ['診察・治療', '歯科', '調剤薬局', '予防接種', '健康診断・人間ドック', 'その他'];
// 確定申告の「医療費控除の明細書」の区分
export const KUBUNS = ['診療・治療', '医薬品購入', '介護保険サービス', 'その他の医療費'];
export const TRANSPORTS = ['公共交通機関', 'タクシー', '車・徒歩など'];
// 受診者の運賃区分。未就学児は大人の付き添いがあれば無料（乳幼児の同伴無料）
export const FARE_TYPES = ['大人', '子供', '未就学児'];

// 医療費控除の足切り額（総所得が200万円未満の人は「所得の5%」が基準になる）
export const DEDUCTION_THRESHOLD = 100000;
export const DEDUCTION_LIMIT = 2000000;

// 原則として控除の対象にならない受診内容
const NON_DEDUCTIBLE_VISITS = ['予防接種', '健康診断・人間ドック'];

// メモなどにこの言葉があったら「対象外かも」と注意を出す
const NON_DEDUCTIBLE_KEYWORDS = [
  { words: ['予防接種', 'ワクチン', '接種'], reason: '予防接種は医療費控除の対象外です' },
  { words: ['健診', '健康診断', '人間ドック', 'ドック', '検診'], reason: '健康診断は対象外です（異常が見つかって治療に進んだ場合は対象）' },
  { words: ['美容', 'ホワイトニング', '脱毛', 'エステ'], reason: '美容目的の施術は対象外です' },
  { words: ['サプリ', 'ビタミン剤', '栄養ドリンク'], reason: '健康維持のためのサプリ・栄養剤は対象外です' },
  { words: ['診断書'], reason: '診断書の作成料は対象外です' },
  { words: ['差額ベッド', '個室'], reason: '自分の希望で選んだ差額ベッド代は対象外です' }
];

export function defaultKubunFor(visitType) {
  return visitType === '調剤薬局' ? '医薬品購入' : '診療・治療';
}

// 受診内容とメモから「対象外かもしれない理由」を集める
export function nonDeductibleReasons({ visitType, memo, providerName }) {
  const reasons = [];
  if (visitType === '予防接種') reasons.push('予防接種は医療費控除の対象外です');
  if (visitType === '健康診断・人間ドック') reasons.push('健康診断は対象外です（異常が見つかって治療に進んだ場合は対象）');
  const text = `${memo || ''} ${providerName || ''}`;
  NON_DEDUCTIBLE_KEYWORDS.forEach((k) => {
    if (k.words.some((w) => text.includes(w)) && !reasons.includes(k.reason)) reasons.push(k.reason);
  });
  return reasons;
}

// 受診内容だけで判断できる「原則対象外」。健診→治療の例外を考慮する
export function isNonDeductibleVisit(visitType, treatmentFollowed) {
  if (!NON_DEDUCTIBLE_VISITS.includes(visitType)) return false;
  if (visitType === '健康診断・人間ドック' && treatmentFollowed) return false;
  return true;
}

function yenInt(v) {
  return Math.max(0, Math.round(Number(v) || 0));
}

// 子供料金が未登録のときの目安：大人の半額（10円未満切り上げ）
export function childFareFromAdult(adult) {
  return Math.ceil(yenInt(adult) / 2 / 10) * 10;
}

// 本人の片道運賃。未就学児は付き添いの大人がいれば0円、いなければ子供料金で計算する
export function patientFare({ fareAdult, fareChild, fareType, companions }) {
  const adult = yenInt(fareAdult);
  const child = yenInt(fareChild) || childFareFromAdult(adult);
  if (fareType === '未就学児') return yenInt(companions) > 0 ? 0 : child;
  if (fareType === '子供') return child;
  return adult;
}

// 交通費 =（本人の運賃 ＋ 付添人数 × 大人運賃）×（往復なら2）
// 付き添いは大人として計算する。車・徒歩は対象外なので0
export function calcTransport({ fareAdult, fareChild, fareType, transport, roundTrip, companions }) {
  if (transport === '車・徒歩など') return 0;
  const adult = yenInt(fareAdult);
  const self = patientFare({ fareAdult, fareChild, fareType, companions });
  const escorts = yenInt(companions) * adult;
  return (self + escorts) * (roundTrip ? 2 : 1);
}

// 年間集計。対象外の記録は集計に入れない
export function summarize(records) {
  const included = records.filter((r) => !r.excluded);
  const medical = included.reduce((s, r) => s + Number(r.amount || 0), 0);
  const transport = included.reduce((s, r) => s + Number(r.transport_amount || 0), 0);
  const reimbursed = included.reduce((s, r) => s + Number(r.reimbursed || 0), 0);
  const net = Math.max(0, medical + transport - reimbursed);
  const deduction = Math.min(DEDUCTION_LIMIT, Math.max(0, net - DEDUCTION_THRESHOLD));
  return { medical, transport, reimbursed, net, deduction, count: included.length, excludedCount: records.length - included.length };
}
