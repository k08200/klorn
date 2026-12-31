/**
 * Traditional characters as their simplified ones, one for one, so that one set of
 * word lists reads both. For matching only: what a user is shown or a mail is quoted
 * as stays as it was written. The length never changes, so positions still fit.
 */

const TRADITIONAL =
  "應繳帳單費電氣寬頻話動險網銀發額總計業務戶號編賬雲數據時間點個閱訂會員贈禮優換購買謝歡開啟領獎勵憑證滿減適這為與來過還處補償載對後麼請們關於張價準備條續約實際執達無節當廳飲顧專屬輕鬆結餘轉註冊選擇樂壽辦聯絡觀長門車煥書學讀聽寫見親愛貴誕慶級線聲麗產週內僅運貨隨贏齡鑒術團導儲繼劃訊寶醫藥麵飯圖標簽復溫環衛壞斷裝潔繡紅兩幾種張麗萬億禮佇";
const SIMPLIFIED =
  "应缴帐单费电气宽频话动险网银发额总计业务户号编账云数据时间点个阅订会员赠礼优换购买谢欢开启领奖励凭证满减适这为与来过还处补偿载对后么请们关于张价准备条续约实际执达无节当厅饮顾专属轻松结余转注册选择乐寿办联络观长门车焕书学读听写见亲爱贵诞庆级线声丽产周内仅运货随赢龄鉴术团导储继划讯宝医药面饭图标签复温环卫坏断装洁绣红两几种张丽万亿礼伫";

const PAIRS = new Map([...TRADITIONAL].map((char, i) => [char, [...SIMPLIFIED][i] ?? char]));
const ANY = new RegExp(`[${[...PAIRS.keys()].join("")}]`, "gu");

export function simplified(text: string): string {
  return text.replace(ANY, (char) => PAIRS.get(char) ?? char);
}
