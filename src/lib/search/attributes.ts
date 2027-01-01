export type GenderFilter = "any" | "female" | "male";

export type AgeFilter = "any" | "child" | "teen" | "adult";

export type AgeGroup = "child" | "teen" | "adult";

export interface WorkAttributes {
  female: boolean;
  male: boolean;
  ageGroups: AgeGroup[];
  labels: string[];
}

export const AGE_GROUP_LABELS: Record<AgeGroup, string> = {
  child: "子ども",
  teen: "学生・10代",
  adult: "大人",
};

const FEMALE_JA =
  /女の子|少女|女子|女性|お姉(?:さん|さま|ちゃん)|彼女|奥(?:さん|様)|人妻|ギャル|姉|妹|母|お母さん|巫女|メイド|看護師|婦人|レディ|ヒロイン/;
const FEMALE_EN =
  /\b(?:1girl|2girls|multiple_girls|girls?|female|women?|woman|ladies|lady|maid|mature_female|old_woman|virtual_youtuber)\b/;

const MALE_JA =
  /男の子|少年|男子|男性|お兄(?:さん|さま|ちゃん)|彼氏|青年|兄|弟|父|お父さん|イケメン|美少年|おじさん|男子(?:高|中|小)生/;
const MALE_EN = /\b(?:1boy|2boys|multiple_boys|boys?|male|men|man|gentleman|father|mature_male|old_man)\b/;

const CHILD_JA =
  /子供|子ども|こども|幼児|園児|小学生|女子小学生|男子小学生|キッズ|赤ちゃん|赤子|ベビー|児童/;
const CHILD_EN = /\b(?:child|children|kid|kids|baby|toddler|elementary school student)\b/;

const TEEN_JA =
  /中学生|女子中学生|男子中学生|高校生|女子高校生|男子高校生|女子高生|男子高生|学生|大学生|10代|ティーン|学生服|学ラン|スクール水着/;
const TEEN_EN =
  /\b(?:student|students|highschool|schoolgirl|schoolboy|teen|teenager|jk|jc|school_uniform|serafuku|sailor_uniform)\b/;

const ADULT_JA =
  /大人|成人|社会人|会社員|OL|サラリーマン|先生|教師|医者|看護師|20代|30代|40代|お姉さん|お姉さま|お兄さん|お兄さま|人妻|熟女|マダム|主婦|母親|父親|大学生/;
const ADULT_EN =
  /\b(?:office worker|office_lady|teacher|doctor|nurse|adult|grown-up|mature_female|mature_male|old_man|old_woman|housewife|businessman|businesswoman)\b/;

export function inferAttributes(work: {
  tags: string[];
  autoTags?: string[];
  title: string;
  description?: string;
}): WorkAttributes {
  const text = [
    ...work.tags,
    ...(work.autoTags ?? []),
    work.title,
    work.description ?? "",
  ]
    .join(" ")
    .normalize("NFKC")
    .toLowerCase();

  const female = FEMALE_JA.test(text) || FEMALE_EN.test(text);
  const male = MALE_JA.test(text) || MALE_EN.test(text);

  const ageGroups: AgeGroup[] = [];
  if (CHILD_JA.test(text) || CHILD_EN.test(text)) ageGroups.push("child");
  if (TEEN_JA.test(text) || TEEN_EN.test(text)) ageGroups.push("teen");
  if (ADULT_JA.test(text) || ADULT_EN.test(text)) ageGroups.push("adult");

  const labels: string[] = [];
  if (female) labels.push("女性");
  if (male) labels.push("男性");
  for (const group of ageGroups) labels.push(AGE_GROUP_LABELS[group]);

  return { female, male, ageGroups, labels };
}

export function matchesGender(attributes: WorkAttributes, filter: GenderFilter): boolean {
  if (filter === "any") return true;
  if (filter === "female") return attributes.female;
  return attributes.male;
}

export function matchesAge(attributes: WorkAttributes, filter: AgeFilter): boolean {
  if (filter === "any") return true;
  return attributes.ageGroups.includes(filter);
}
