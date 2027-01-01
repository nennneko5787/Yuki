/**
 * 検索文からタグ一致ボーナス用のキーワードを抽出する簡易トークナイザ。
 * 検索自体は埋め込みベクトルのコサイン類似度が主役で、こちらは補助。
 *
 * Intl.Segmenter は「猫耳」を「猫/耳」、「巨乳」を「巨/乳」に分割することがあるため、
 * 助詞などを挟まずに連続する漢字・カタカナ片を結合して複合語に戻す。
 */

export function normalizeText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

const SINGLE_KANJI_NOUNS = new Set(
  (
    "猫犬海空山川森花鳥魚月星雪雨風雲光影夢愛人手目顔服靴傘本家街町村木草水火氷音色赤青白黒金銀桜" +
    "秋夏春冬朝夜昼今日年島城駅車船橋窓絵牙翼羽角尾爪胸尻乳耳首腕指脚足腰肌髪瞳眼口鼻背腹体子" +
    "姉妹兄父母友王王子姫騎士剣盾弓槍銃薬酒肉パン"
  ).split(""),
);

const STOP_WORDS = new Set([
  // 日本語の助詞・補助語
  "の", "で", "が", "を", "に", "は", "と", "や", "も", "へ", "て", "た", "だ",
  "です", "ます", "いる", "ある", "する", "した", "して", "なる", "ない", "たい",
  "れる", "られる", "せる", "さん", "ちゃん", "くん", "風", "系", "感じ", "ところ",
  "もの", "こと", "ため", "よう", "ような", "みたい", "っぽい", "画像", "写真",
  "イラスト", "素材", "作品", "検索", "探す", "見る", "見せて", "ください",
  "お願い", "欲しい", "化", "性", "的", "っぽ", "的な", "い", "ん",
  // 英語のストップワード
  "a", "an", "the", "on", "in", "at", "of", "to", "and", "or", "with", "for",
  "is", "are", "was", "were", "be", "by", "from", "that", "this", "it", "its",
  "style", "picture", "image", "photo", "illustration", "drawing", "artwork",
]);

const CLEANUP_PATTERNS: RegExp[] = [
  /https?:\/\/\S+/g,
  /(?:を|が)?(?:探して|探せる|探したい|検索して|検索|見せて|見たい|ください|下さい|お願い(?:します)?|欲しい|ほしい|ちょうだい)(?:ください)?/g,
  /みたいな|のような|みたい|っぽい|感じの|風の|系の/g,
  /(?:画像|写真|イラスト|素材|作品)(?:を|が|の)?/g,
  /[!?！？。、,，]+/g,
];

const segmenter = new Intl.Segmenter("ja", { granularity: "word" });

function isKanjiOrKatakanaOnly(token: string): boolean {
  return /^[\u3005\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaffー]+$/.test(token);
}

function isHiraganaOnly(token: string): boolean {
  return /^[\u3041-\u309fー]+$/.test(token);
}

export function extractKeywords(input: string): string[] {
  let text = normalizeText(input).trim();
  if (!text) return [];

  for (const pattern of CLEANUP_PATTERNS) {
    text = text.replace(pattern, " ");
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return [];

  // 「ぽっちゃり」「むっちり」のようなひらがなだけの語は、分割せずそのまま1語として扱う
  if (text.length >= 2 && text.length <= 16 && isHiraganaOnly(text)) {
    return [text];
  }

  interface Chunk {
    text: string;
    end: number;
    pureKanjiKata: boolean;
  }

  const chunks: Chunk[] = [];
  let current: Chunk | null = null;

  const flush = () => {
    if (current) {
      chunks.push(current);
      current = null;
    }
  };

  for (const part of segmenter.segment(text)) {
    if (!part.isWordLike) {
      flush();
      continue;
    }
    const token = part.segment.trim();
    if (!token) {
      flush();
      continue;
    }
    if (STOP_WORDS.has(token)) {
      flush();
      continue;
    }
    // 短いひらがな片（助詞・活用語尾・「ちゃり」のような断片）は区切りとして扱う
    if (isHiraganaOnly(token) && token.length < 4) {
      flush();
      continue;
    }
    if (/^[a-z]$/.test(token) || /^\d+$/.test(token)) {
      flush();
      continue;
    }

    const start = part.index;
    const end = part.index + part.segment.length;
    const pureKanjiKata = isKanjiOrKatakanaOnly(token);

    if (current && current.pureKanjiKata && pureKanjiKata && current.end === start) {
      current.text += token;
      current.end = end;
    } else {
      flush();
      current = { text: token, end, pureKanjiKata };
    }
  }
  flush();

  const keywords: string[] = [];
  const seen = new Set<string>();

  for (const chunk of chunks) {
    const word = chunk.text.trim();
    if (!word || seen.has(word)) continue;
    if (/^[\u4e00-\u9fff]$/.test(word) && !SINGLE_KANJI_NOUNS.has(word)) {
      // 1文字の漢字は名詞としてよく使うものだけ残す（動詞の語幹を落とすため）
      continue;
    }
    if (/^[\u30a0-\u30ff]$/.test(word)) continue; // 1文字のカタカナ
    if (/^[\u3041-\u309f]+$/.test(word) && word.length < 4) continue;
    seen.add(word);
    keywords.push(word);
  }

  return keywords.slice(0, 12);
}
