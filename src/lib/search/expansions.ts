import { normalizeText } from "./query";

interface ExpansionRule {
  pattern: RegExp;
  terms: string[];
}

/**
 * 口語表現から Pixiv タグ・属性タグとして使われやすい語への簡易展開辞書。
 * 検索文全体の意味（CLIP埋め込み）に加えて、タグ一致ボーナスの対象を増やす目的。
 */
const EXPANSION_RULES: ExpansionRule[] = [
  // 身体特徴
  {
    pattern: /(?:胸|おっぱい|バスト|乳).{0,4}(?:大き|でか|巨|爆|豊か)|(?:巨乳|爆乳|おっぱい|大きな胸|大きい胸|着衣巨乳|谷間)/,
    terms: ["巨乳", "爆乳", "着衣巨乳", "おっぱい", "大きな胸", "胸が大きい"],
  },
  {
    pattern: /(?:尻|お尻|ケツ|ヒップ|臀).{0,4}(?:大き|でか|巨)|(?:デカ尻|大きなお尻|安産型|大きいお尻)/,
    terms: ["デカ尻", "大きなお尻", "安産型", "尻", "ケツ", "お尻が大きい"],
  },
  {
    pattern: /(?:ぽっちゃり|ふくよか|むっちり|肉感|肉付き|太って|太め|恰幅|グラマー|豊満)/,
    terms: ["ぽっちゃり", "ふくよか", "むっちり", "肉感", "太もも", "グラマー"],
  },
  {
    pattern: /(?:筋肉|マッチョ|ムキムキ|筋トレ)/,
    terms: ["筋肉", "筋肉質", "マッチョ", "腹筋"],
  },
  {
    pattern: /(?:細身|スリム|ほっそり|華奢)/,
    terms: ["細身", "スリム", "華奢"],
  },

  // 耳・髪型
  {
    pattern: /(?:猫耳|ねこみみ|ネコミミ|猫みみ|ケモ耳|ケモミミ|獣耳|ケモノ耳)/,
    terms: ["猫耳", "ケモ耳", "ケモミミ", "獣耳", "猫耳娘", "ネコミミ"],
  },
  {
    pattern: /(?:ツインテール|二つ結び)/,
    terms: ["ツインテール", "ツーサイドアップ"],
  },
  {
    pattern: /(?:ポニーテール|ポニテ)/,
    terms: ["ポニーテール", "ハイポニーテール"],
  },
  {
    pattern: /(?:ロングヘア|長い髪|髪が長い|ロングヘアー)/,
    terms: ["ロングヘア", "長髪"],
  },
  {
    pattern: /(?:ショートヘア|短い髪|髪が短い|ショートカット|ベリーショート)/,
    terms: ["ショートヘア", "ショートカット"],
  },
  {
    pattern: /(?:三つ編み|編み込み|おさげ)/,
    terms: ["三つ編み", "編み込み", "おさげ"],
  },
  {
    pattern: /(?:お団子|団子ヘア|まとめ髪|シニヨン)/,
    terms: ["お団子", "お団子ヘア", "シニョン"],
  },
  {
    pattern: /(?:前髪|ぱっつん)/,
    terms: ["前髪", "ぱっつん"],
  },

  // 髪色
  {
    pattern: /(?:銀髪|白髪|シルバーヘア)/,
    terms: ["銀髪", "白髪", "銀髪ロング"],
  },
  {
    pattern: /(?:金髪|ブロンド)/,
    terms: ["金髪", "ブロンド"],
  },
  {
    pattern: /(?:黒髪)/,
    terms: ["黒髪", "黒髪ロング"],
  },
  {
    pattern: /(?:茶髪|ブラウン|褐色の髪)/,
    terms: ["茶髪", "ブラウン"],
  },
  {
    pattern: /(?:青髪|青い髪|水色髪|水色の髪)/,
    terms: ["青髪", "水色髪", "青髪ロング"],
  },
  {
    pattern: /(?:ピンク髪|桃色の髪|ピンクの髪)/,
    terms: ["ピンク髪", "桃色髪"],
  },
  {
    pattern: /(?:赤髪|赤い髪|レッドヘア)/,
    terms: ["赤髪", "赤い髪"],
  },
  {
    pattern: /(?:紫髪|紫の髪|パープルヘア)/,
    terms: ["紫髪", "紫の髪"],
  },

  // 目
  {
    pattern: /(?:(?:青|青い|水色|ブルー).{0,2}(?:目|瞳|アイズ)|青目)/,
    terms: ["青い目", "水色の目", "青い瞳"],
  },
  {
    pattern: /(?:(?:赤|赤い|紅|レッド).{0,2}(?:目|瞳|アイズ)|赤目)/,
    terms: ["赤い目", "赤い瞳"],
  },
  {
    pattern: /(?:(?:緑|緑色|グリーン).{0,2}(?:目|瞳|アイズ)|緑目)/,
    terms: ["緑の目", "緑色の目"],
  },
  {
    pattern: /(?:(?:黄|黄色|金|金色|イエロー|ゴールド).{0,2}(?:目|瞳|アイズ)|金目)/,
    terms: ["黄色い目", "金色の目"],
  },
  {
    pattern: /(?:(?:紫|紫色|パープル|紫紺).{0,2}(?:目|瞳|アイズ)|紫目)/,
    terms: ["紫の目", "紫の瞳"],
  },
  {
    pattern: /(?:(?:ピンク|桃色|ローズ).{0,2}(?:目|瞳|アイズ))/,
    terms: ["ピンクの目", "桃色の目"],
  },
  {
    pattern: /(?:(?:茶色|茶|ブラウン).{0,2}(?:目|瞳|アイズ)|茶目)/,
    terms: ["茶色い目", "茶色の目"],
  },
  {
    pattern: /(?:(?:黒|黒い|ブラック).{0,2}(?:目|瞳|アイズ)|黒目)/,
    terms: ["黒い目", "黒目"],
  },
  {
    pattern: /(?:異色瞳|オッドアイ|片目.{0,4}色)/,
    terms: ["異色瞳", "オッドアイ"],
  },
  {
    pattern: /(?:閉じた目|目を閉じ|閉眼)/,
    terms: ["閉じた目", "目を閉じる"],
  },

  // 服装・装飾
  {
    pattern: /(?:制服|セーラー服|学生服|JK|女子高生|スクール水着)/i,
    terms: ["制服", "セーラー服", "学生服", "JK", "女子高生"],
  },
  {
    pattern: /(?:教室|学校|授業|黒板|机)/,
    terms: ["教室", "学校", "制服", "机", "黒板"],
  },
  {
    pattern: /(?:メイド服|メイド|maid)/i,
    terms: ["メイド", "メイド服", "メイドさん"],
  },
  {
    pattern: /(?:和服|着物|浴衣|きもの)/,
    terms: ["和服", "着物", "浴衣"],
  },
  {
    pattern: /(?:ドレス|ワンピース|ローブ)/,
    terms: ["ドレス", "ワンピース"],
  },
  {
    pattern: /(?:私服|カジュアル|普段着)/,
    terms: ["私服", "カジュアル"],
  },
  {
    pattern: /(?:コート|ジャケット|上着)/,
    terms: ["コート", "ジャケット"],
  },
  {
    pattern: /(?:パーカー|フード)/,
    terms: ["パーカー", "フード"],
  },
  {
    pattern: /(?:スカート|ミニスカ)/,
    terms: ["スカート", "ミニスカート"],
  },
  {
    pattern: /(?:ズボン|パンツ|スラックス|ジーンズ)/,
    terms: ["ズボン", "パンツ", "ジーンズ"],
  },
  {
    pattern: /(?:水着|ビキニ|swimsuit)/i,
    terms: ["水着", "ビキニ"],
  },
  {
    pattern: /(?:鎧|アーマー|甲冑)/,
    terms: ["鎧", "アーマー"],
  },
  {
    pattern: /(?:魔女|魔女っ子)/,
    terms: ["魔女", "魔女帽子", "とんがり帽子"],
  },
  {
    pattern: /(?:リボン|蝶ネクタイ)/,
    terms: ["リボン", "蝶ネクタイ"],
  },
  {
    pattern: /(?:メガネ|眼鏡|めがね)/,
    terms: ["メガネ", "眼鏡"],
  },
  {
    pattern: /(?:マスク|仮面)/,
    terms: ["マスク", "仮面"],
  },
  {
    pattern: /(?:マフラー|スカーフ)/,
    terms: ["マフラー", "スカーフ"],
  },
  {
    pattern: /(?:手袋|グローブ)/,
    terms: ["手袋", "グローブ"],
  },
  {
    pattern: /(?:ブーツ|長靴)/,
    terms: ["ブーツ", "長靴"],
  },
  {
    pattern: /(?:帽子|ハット)/,
    terms: ["帽子", "ハット"],
  },

  // 持ち物
  {
    pattern: /(?:花|花束|フラワー).{0,4}(?:持|握|抱)|(?:持|握|抱).{0,4}(?:花|花束)/,
    terms: ["花を持っている", "花", "花束"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|握って|構えて|抱えて|さして).{0,6}傘|傘を持)/,
    terms: ["傘を持っている", "傘"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|握って|構えて|抱えて).{0,6}(?:剣|刀)|(?:剣|刀)を持|剣を構|抜刀)/,
    terms: ["剣を持っている", "剣", "刀"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|開いて|読んで).{0,6}(?:本|書物)|本を読|読書|読んでいる)/,
    terms: ["本を持っている", "本", "読書"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|見て|いじって).{0,6}(?:スマホ|携帯|ケータイ)|スマホを見|携帯を見)/,
    terms: ["スマホを持っている", "スマホ", "携帯"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|飲んで).{0,6}(?:カップ|コップ|マグ|飲み物|お茶|コーヒー)|カップを持)/,
    terms: ["カップを持っている", "カップ", "飲み物"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|食べて).{0,6}(?:食べ物|パン|ケーキ|アイス|果物|リンゴ|スイーツ)|食事|食べている)/,
    terms: ["食べ物を持っている", "食べ物", "食事"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|抱いて|抱っこ).{0,6}(?:猫|ねこ|ネコ)|猫を抱)/,
    terms: ["猫を抱いている", "猫", "抱っこ"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|抱いて|抱きしめ).{0,6}(?:ぬいぐるみ|人形|おもちゃ)|ぬいぐるみを持)/,
    terms: ["ぬいぐるみを持っている", "ぬいぐるみ"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|肩に|背負って).{0,6}(?:バッグ|カバン|リュック|鞄)|バッグを持)/,
    terms: ["バッグを持っている", "バッグ", "カバン"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|浮かべて).{0,6}(?:風船|バルーン)|風船を持)/,
    terms: ["風船を持っている", "風船"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|歌って).{0,6}マイク|マイクを持|歌っている|歌う)/,
    terms: ["マイクを持っている", "マイク", "歌う"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|弾いて|演奏).{0,6}(?:楽器|ギター|ピアノ|バイオリン|琴|フルート)|演奏|弾いている|ギター|ピアノ)/,
    terms: ["楽器を演奏している", "楽器", "ギター", "ピアノ"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:杖|ステッキ|魔法の杖)|杖を持|杖を構)/,
    terms: ["杖を持っている", "杖", "ステッキ"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:銃|ピストル|ライフル)|銃を構|銃を持)/,
    terms: ["銃を持っている", "銃", "武器"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:武器|槍|弓|斧|ハンマー)|武器を持|槍を持|弓を持)/,
    terms: ["武器を持っている", "武器", "槍", "弓"],
  },
  {
    pattern: /(?:手に持|持っている|持ち物|手にしている|何かを持|何を持)/,
    terms: ["何かを持っている", "手に持っている"],
  },

  // 動作・姿勢
  {
    pattern: /(?:微笑|笑顔|笑って|笑う|ほほえみ)/,
    terms: ["笑顔", "微笑み", "笑う"],
  },
  {
    pattern: /(?:泣いて|泣く|泣き顔|涙|泣いている)/,
    terms: ["泣く", "泣き顔", "涙"],
  },
  {
    pattern: /(?:座って|座る|座り|椅子に座|腰掛|座っている)/,
    terms: ["座る", "座っている"],
  },
  {
    pattern: /(?:立って|立つ|立ち姿|立ち絵|立っている)/,
    terms: ["立つ", "立っている"],
  },
  {
    pattern: /(?:歩いて|歩く|散歩|歩いている)/,
    terms: ["歩く", "歩いている", "散歩"],
  },
  {
    pattern: /(?:走って|走る|ダッシュ|駆け|走っている)/,
    terms: ["走る", "走っている"],
  },
  {
    pattern: /(?:飛んで|飛ぶ|ジャンプ|跳躍|飛んでいる)/,
    terms: ["飛ぶ", "飛んでいる", "ジャンプ"],
  },
  {
    pattern: /(?:泳いで|泳ぐ|水泳|泳いでいる)/,
    terms: ["泳ぐ", "泳いでいる", "水着"],
  },
  {
    pattern: /(?:踊って|踊る|ダンス|躍り|舞う)/,
    terms: ["踊る", "ダンス"],
  },
  {
    pattern: /(?:寝そべ|寝転|横にな|寝ている|眠って|眠る|寝る)/,
    terms: ["寝そべる", "横になる", "眠る"],
  },
  {
    pattern: /(?:抱きつ|抱きしめ|ハグ|抱っこ)/,
    terms: ["抱きつく", "抱きしめる", "ハグ"],
  },
  {
    pattern: /(?:手を振|手をふ|waving)/i,
    terms: ["手を振る", "手を振っている"],
  },
  {
    pattern: /(?:振り返|後ろを向|見返)/,
    terms: ["振り返る", "見返り"],
  },
  {
    pattern: /(?:戦って|戦う|バトル|戦闘|戦っている)/,
    terms: ["戦う", "戦闘", "バトル"],
  },
  {
    pattern: /(?:料理|クッキング|台所|キッチン|作っている)/,
    terms: ["料理", "キッチン", "台所"],
  },
  {
    pattern: /(?:指さし|指差|指をさ)/,
    terms: ["指さす", "指差し"],
  },
  {
    pattern: /(?:手を繋|手をつな|つないで)/,
    terms: ["手を繋ぐ", "手を繋いでいる"],
  },
  {
    pattern: /(?:キス|接吻|くちづけ)/,
    terms: ["キス", "接吻"],
  },

  // 風景
  {
    pattern: /(?:夕暮れ|夕焼け|黄昏|夕方|夕日)/,
    terms: ["夕暮れ", "夕焼け", "黄昏", "夕日", "夕方"],
  },
  {
    pattern: /(?:星空|夜空|満天の星|星が)/,
    terms: ["星空", "夜空", "星", "満天の星"],
  },
  {
    pattern: /(?:海辺|海|砂浜|ビーチ|海岸|波打ち際)/,
    terms: ["海", "海辺", "砂浜", "ビーチ", "海岸", "波"],
  },
  {
    pattern: /(?:^|[^猫])猫(?![猫耳娘])|ねこ|ネコ|子猫|黒猫|白猫/,
    terms: ["猫", "ねこ", "ネコ", "子猫", "黒猫", "白猫"],
  },
  {
    pattern: /(?:森|森林|木々|林)/,
    terms: ["森", "森林", "木々", "自然"],
  },
  {
    pattern: /(?:桜|サクラ|花見|桜並木|桜吹雪)/,
    terms: ["桜", "桜並木", "桜吹雪", "花見"],
  },
];

/**
 * WD Tagger の元タグ（Danbooru英語タグ）へ直接つなぐ展開。
 * 画像から推定した auto_tags は元タグのまま保存しているので、日本語の検索語から
 * 対応する英語タグを引けるようにしておく。
 */
const DANBOORU_RULES: ExpansionRule[] = [
  // 身体特徴
  {
    pattern: /(?:胸|おっぱい|バスト|乳).{0,4}(?:大き|でか|巨|爆|豊か)|(?:巨乳|爆乳|おっぱい|大きな胸|大きい胸|谷間)/,
    terms: ["large_breasts", "huge_breasts", "gigantic_breasts"],
  },
  {
    pattern: /(?:尻|お尻|ケツ|ヒップ|臀).{0,4}(?:大き|でか|巨)|(?:デカ尻|大きなお尻|安産型|大きいお尻)/,
    terms: ["wide_hips", "large_ass"],
  },
  {
    pattern: /(?:ぽっちゃり|ふくよか|むっちり|肉感|肉付き|太って|太め|恰幅|グラマー|豊満)/,
    terms: ["chubby", "plump", "thick_thighs"],
  },
  {
    pattern: /(?:筋肉|マッチョ|ムキムキ|筋トレ)/,
    terms: ["muscular", "muscular_female", "muscular_male"],
  },
  {
    pattern: /(?:細身|スリム|ほっそり|華奢)/,
    terms: ["slender", "slim"],
  },

  // 耳・髪型
  {
    pattern: /(?:猫耳|ねこみみ|ネコミミ|猫みみ)/,
    terms: ["cat_ears", "animal_ears"],
  },
  {
    pattern: /(?:ケモ耳|ケモミミ|獣耳|ケモノ耳)/,
    terms: ["animal_ears", "kemonomimi", "fox_ears", "wolf_ears"],
  },
  {
    pattern: /(?:ツインテール|二つ結び)/,
    terms: ["twintails", "short_twintails"],
  },
  {
    pattern: /(?:ポニーテール|ポニテ)/,
    terms: ["ponytail", "short_ponytail"],
  },
  {
    pattern: /(?:ロングヘア|長い髪|髪が長い|ロングヘアー)/,
    terms: ["long_hair", "very_long_hair"],
  },
  {
    pattern: /(?:ショートヘア|短い髪|髪が短い|ショートカット|ベリーショート)/,
    terms: ["short_hair"],
  },
  {
    pattern: /(?:三つ編み|編み込み|おさげ)/,
    terms: ["braid", "twin_braids", "single_braid", "crown_braid"],
  },
  {
    pattern: /(?:お団子|団子ヘア|まとめ髪|シニヨン)/,
    terms: ["hair_bun", "double_bun", "single_hair_bun"],
  },
  {
    pattern: /(?:ストレート|真っ直ぐ|まっすぐ)/,
    terms: ["straight_hair"],
  },
  {
    pattern: /(?:ウェーブ|巻き髪|カール)/,
    terms: ["wavy_hair", "curly_hair"],
  },
  {
    pattern: /(?:前髪|ぱっつん)/,
    terms: ["bangs", "blunt_bangs"],
  },
  {
    pattern: /(?:アホ毛)/,
    terms: ["ahoge"],
  },
  {
    pattern: /(?:姫カット)/,
    terms: ["hime_cut"],
  },

  // 髪色
  {
    pattern: /(?:銀髪|白髪|シルバーヘア)/,
    terms: ["silver_hair", "grey_hair", "white_hair"],
  },
  {
    pattern: /(?:金髪|ブロンド)/,
    terms: ["blonde_hair"],
  },
  {
    pattern: /(?:黒髪)/,
    terms: ["black_hair"],
  },
  {
    pattern: /(?:茶髪|ブラウン|褐色の髪)/,
    terms: ["brown_hair", "light_brown_hair"],
  },
  {
    pattern: /(?:青髪|青い髪)/,
    terms: ["blue_hair"],
  },
  {
    pattern: /(?:水色髪|水色の髪|水髪)/,
    terms: ["aqua_hair", "light_blue_hair"],
  },
  {
    pattern: /(?:ピンク髪|桃色の髪|ピンクの髪)/,
    terms: ["pink_hair"],
  },
  {
    pattern: /(?:赤髪|赤い髪|レッドヘア)/,
    terms: ["red_hair"],
  },
  {
    pattern: /(?:紫髪|紫の髪|パープルヘア)/,
    terms: ["purple_hair"],
  },
  {
    pattern: /(?:緑髪|緑の髪|グリーンヘア)/,
    terms: ["green_hair"],
  },

  // 目
  {
    pattern: /(?:(?:青|青い|水色|ブルー).{0,2}(?:目|瞳|アイズ)|青目)/,
    terms: ["blue_eyes", "aqua_eyes"],
  },
  {
    pattern: /(?:(?:赤|赤い|紅|レッド).{0,2}(?:目|瞳|アイズ)|赤目)/,
    terms: ["red_eyes"],
  },
  {
    pattern: /(?:(?:緑|緑色|グリーン).{0,2}(?:目|瞳|アイズ)|緑目)/,
    terms: ["green_eyes"],
  },
  {
    pattern: /(?:(?:黄|黄色|金|金色|イエロー|ゴールド).{0,2}(?:目|瞳|アイズ)|金目)/,
    terms: ["yellow_eyes"],
  },
  {
    pattern: /(?:(?:紫|紫色|パープル|紫紺).{0,2}(?:目|瞳|アイズ)|紫目)/,
    terms: ["purple_eyes"],
  },
  {
    pattern: /(?:(?:ピンク|桃色|ローズ).{0,2}(?:目|瞳|アイズ))/,
    terms: ["pink_eyes"],
  },
  {
    pattern: /(?:(?:茶色|茶|ブラウン).{0,2}(?:目|瞳|アイズ)|茶目)/,
    terms: ["brown_eyes"],
  },
  {
    pattern: /(?:(?:黒|黒い|ブラック).{0,2}(?:目|瞳|アイズ)|黒目)/,
    terms: ["black_eyes"],
  },
  {
    pattern: /(?:灰色の目|グレーの目|グレーアイズ)/,
    terms: ["grey_eyes"],
  },
  {
    pattern: /(?:オレンジの目|橙色の目)/,
    terms: ["orange_eyes"],
  },
  {
    pattern: /(?:異色瞳|オッドアイ|片目.{0,4}色)/,
    terms: ["heterochromia", "two-tone_eyes"],
  },
  {
    pattern: /(?:閉じた目|目を閉じ|閉眼)/,
    terms: ["closed_eyes"],
  },

  // 服装・装飾
  {
    pattern: /(?:制服|セーラー服|学生服|JK|女子高生|スクール水着)/i,
    terms: ["school_uniform", "serafuku", "uniform", "serafuku"],
  },
  {
    pattern: /(?:教室|学校|授業|黒板|机)/,
    terms: ["classroom", "school", "blackboard", "desk"],
  },
  {
    pattern: /(?:メイド服|メイド|maid)/i,
    terms: ["maid", "maid_apron", "maid_headdress"],
  },
  {
    pattern: /(?:和服|着物|浴衣|きもの)/,
    terms: ["kimono", "japanese_clothes", "yukata"],
  },
  {
    pattern: /(?:ドレス|ワンピース|ローブ)/,
    terms: ["dress"],
  },
  {
    pattern: /(?:私服|カジュアル|普段着)/,
    terms: ["casual"],
  },
  {
    pattern: /(?:コート|ジャケット|上着)/,
    terms: ["coat", "jacket"],
  },
  {
    pattern: /(?:パーカー|フード)/,
    terms: ["hoodie"],
  },
  {
    pattern: /(?:セーター|ニット)/,
    terms: ["sweater"],
  },
  {
    pattern: /(?:スカート|ミニスカ)/,
    terms: ["skirt", "pleated_skirt", "miniskirt"],
  },
  {
    pattern: /(?:ズボン|パンツ|スラックス|ジーンズ)/,
    terms: ["pants", "jeans", "shorts"],
  },
  {
    pattern: /(?:水着|ビキニ|swimsuit)/i,
    terms: ["swimsuit", "bikini"],
  },
  {
    pattern: /(?:鎧|アーマー|甲冑)/,
    terms: ["armor", "breastplate"],
  },
  {
    pattern: /(?:魔女|魔女っ子)/,
    terms: ["witch_hat", "witch"],
  },
  {
    pattern: /(?:リボン|蝶ネクタイ)/,
    terms: ["ribbon", "hair_ribbon", "hair_bow"],
  },
  {
    pattern: /(?:メガネ|眼鏡|めがね)/,
    terms: ["glasses", "eyewear"],
  },
  {
    pattern: /(?:マスク|仮面)/,
    terms: ["mask"],
  },
  {
    pattern: /(?:マフラー|スカーフ)/,
    terms: ["scarf"],
  },
  {
    pattern: /(?:手袋|グローブ)/,
    terms: ["gloves"],
  },
  {
    pattern: /(?:ブーツ|長靴)/,
    terms: ["boots"],
  },
  {
    pattern: /(?:帽子|ハット)/,
    terms: ["hat", "witch_hat", "beret"],
  },
  {
    pattern: /(?:エプロン)/,
    terms: ["apron"],
  },
  {
    pattern: /(?:マント|ケープ)/,
    terms: ["cape"],
  },
  {
    pattern: /(?:巫女)/,
    terms: ["miko"],
  },
  {
    pattern: /(?:ナース|看護師)/,
    terms: ["nurse", "nurse_cap"],
  },
  {
    pattern: /(?:OL|会社員|社会人)/i,
    terms: ["office_lady", "suit"],
  },
  {
    pattern: /(?:ニーハイ|サイハイ)/,
    terms: ["thighhighs"],
  },

  // 持ち物
  {
    pattern: /(?:花|花束|フラワー).{0,4}(?:持|握|抱)|(?:持|握|抱).{0,4}(?:花|花束)/,
    terms: ["holding_flower", "holding_bouquet"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|握って|構えて|抱えて|さして).{0,6}傘|傘を持)/,
    terms: ["holding_umbrella", "umbrella"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|握って|構えて|抱えて).{0,6}(?:剣|刀)|(?:剣|刀)を持|剣を構|抜刀)/,
    terms: ["holding_sword", "sword", "katana"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|開いて|読んで).{0,6}(?:本|書物)|本を読|読書|読んでいる)/,
    terms: ["holding_book", "book", "reading"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|見て|いじって).{0,6}(?:スマホ|携帯|ケータイ)|スマホを見|携帯を見)/,
    terms: ["holding_phone", "phone", "cellphone"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|飲んで).{0,6}(?:カップ|コップ|マグ|飲み物|お茶|コーヒー)|カップを持)/,
    terms: ["holding_cup", "holding_mug", "cup", "teacup"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|食べて).{0,6}(?:食べ物|パン|ケーキ|アイス|果物|リンゴ|スイーツ)|食事|食べている)/,
    terms: ["holding_food", "holding_plate", "holding_basket", "food"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|抱いて|抱っこ).{0,6}(?:猫|ねこ|ネコ)|猫を抱)/,
    terms: ["holding_animal", "holding_cat", "cat"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|抱いて|抱きしめ).{0,6}(?:ぬいぐるみ|人形|おもちゃ)|ぬいぐるみを持)/,
    terms: ["holding_stuffed_toy", "stuffed_toy", "plushie"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|肩に|背負って).{0,6}(?:バッグ|カバン|リュック|鞄)|バッグを持)/,
    terms: ["holding_bag", "bag", "handbag", "backpack"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|浮かべて).{0,6}(?:風船|バルーン)|風船を持)/,
    terms: ["holding_balloon", "balloon"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|歌って).{0,6}マイク|マイクを持|歌っている|歌う)/,
    terms: ["holding_microphone", "microphone", "singing"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|弾いて|演奏).{0,6}(?:楽器|ギター|ピアノ|バイオリン|琴|フルート)|演奏|弾いている|ギター|ピアノ)/,
    terms: ["holding_instrument", "instrument", "guitar", "piano"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:杖|ステッキ|魔法の杖)|杖を持|杖を構)/,
    terms: ["holding_staff", "staff", "magic_wand"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:銃|ピストル|ライフル)|銃を構|銃を持)/,
    terms: ["holding_gun", "gun", "rifle", "handgun"],
  },
  {
    pattern: /(?:(?:手に|持って|持ち|構えて).{0,6}(?:武器|槍|弓|斧|ハンマー)|武器を持|槍を持|弓を持)/,
    terms: ["holding_weapon", "holding_polearm", "weapon", "spear"],
  },
  {
    pattern: /(?:手に持|持っている|持ち物|手にしている|何かを持|何を持|手に取)/,
    terms: ["holding"],
  },

  // 動作・姿勢
  {
    pattern: /(?:微笑|笑顔|笑って|笑う|ほほえみ)/,
    terms: ["smile", "smiling"],
  },
  {
    pattern: /(?:泣いて|泣く|泣き顔|涙|泣いている)/,
    terms: ["crying", "tears"],
  },
  {
    pattern: /(?:座って|座る|座り|椅子に座|腰掛|座っている)/,
    terms: ["sitting"],
  },
  {
    pattern: /(?:立って|立つ|立ち姿|立ち絵|立っている)/,
    terms: ["standing"],
  },
  {
    pattern: /(?:歩いて|歩く|散歩|歩いている)/,
    terms: ["walking"],
  },
  {
    pattern: /(?:走って|走る|ダッシュ|駆け|走っている)/,
    terms: ["running"],
  },
  {
    pattern: /(?:飛んで|飛ぶ|ジャンプ|跳躍|飛んでいる)/,
    terms: ["flying", "jumping"],
  },
  {
    pattern: /(?:泳いで|泳ぐ|水泳|泳いでいる)/,
    terms: ["swimming"],
  },
  {
    pattern: /(?:踊って|踊る|ダンス|躍り|舞う)/,
    terms: ["dancing"],
  },
  {
    pattern: /(?:歌って|歌う|歌っている|歌唱)/,
    terms: ["singing"],
  },
  {
    pattern: /(?:本を読|読書|読んでいる)/,
    terms: ["reading"],
  },
  {
    pattern: /(?:食べて|食べている|食事|ご飯を)/,
    terms: ["eating"],
  },
  {
    pattern: /(?:寝そべ|寝転|横にな|寝ている)/,
    terms: ["lying"],
  },
  {
    pattern: /(?:眠って|眠る|寝る|寝ている|睡眠)/,
    terms: ["sleeping"],
  },
  {
    pattern: /(?:抱きつ|抱きしめ|ハグ|抱っこ)/,
    terms: ["hugging", "hug"],
  },
  {
    pattern: /(?:手を振|手をふ|waving)/i,
    terms: ["waving"],
  },
  {
    pattern: /(?:振り返|後ろを向|見返)/,
    terms: ["looking_back"],
  },
  {
    pattern: /(?:戦って|戦う|バトル|戦闘|戦っている)/,
    terms: ["fighting"],
  },
  {
    pattern: /(?:料理|クッキング|台所|キッチン|作っている)/,
    terms: ["cooking"],
  },
  {
    pattern: /(?:指さし|指差|指をさ)/,
    terms: ["pointing"],
  },
  {
    pattern: /(?:手を繋|手をつな|つないで)/,
    terms: ["holding_hands"],
  },
  {
    pattern: /(?:キス|接吻|くちづけ)/,
    terms: ["kiss"],
  },
  {
    pattern: /(?:しゃが|スクワット)/,
    terms: ["squatting"],
  },
  {
    pattern: /(?:ピース|Vサイン|ブイサイン)/i,
    terms: ["peace_sign", "v_sign"],
  },
  {
    pattern: /(?:照れ|赤面|恥ずかし)/,
    terms: ["blush"],
  },

  // 風景
  {
    pattern: /(?:夕暮れ|夕焼け|黄昏|夕方|夕日)/,
    terms: ["sunset", "evening", "twilight"],
  },
  {
    pattern: /(?:星空|夜空|満天の星|星が)/,
    terms: ["starry_sky", "night", "night_sky"],
  },
  {
    pattern: /(?:海辺|海|砂浜|ビーチ|海岸|波打ち際)/,
    terms: ["ocean", "beach", "sea"],
  },
  {
    pattern: /(?:^|[^猫])猫(?![猫耳娘])|ねこ|ネコ|子猫|黒猫|白猫/,
    terms: ["cat"],
  },
  {
    pattern: /(?:森|森林|木々|林)/,
    terms: ["forest", "tree"],
  },
  {
    pattern: /(?:桜|サクラ|花見|桜並木|桜吹雪)/,
    terms: ["cherry_blossoms", "sakura"],
  },
];

export function getQueryExpansions(query: string, existingKeywords: string[] = []): string[] {
  const normalized = normalizeText(query);
  const seen = new Set(existingKeywords.map((keyword) => normalizeText(keyword)));
  const expansions: string[] = [];

  for (const rule of [...EXPANSION_RULES, ...DANBOORU_RULES]) {
    if (!rule.pattern.test(normalized)) continue;
    for (const term of rule.terms) {
      const key = normalizeText(term);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      expansions.push(term);
    }
  }

  return expansions.slice(0, 32);
}
