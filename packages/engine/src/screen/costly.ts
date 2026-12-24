/**
 * An element whose name sends, pays, publishes or deletes, in the languages the apps speak: what an agent's act on a
 * person's own apps asks about (ADR 0258), and what a script never clicks (ADR 0332).
 * ponytail: words, not the judge's costly question (no model call per click); a plain "OK" that confirms a delete
 * isn't caught by them. A script asks the judge too (`actionCosts`); the apps don't yet.
 */
const LATIN_COSTLY = [
  "send|pay|buy|purchase|checkout|check out|place order|publish|post|tweet|delete|remove|erase|trash|discard|submit",
  "transfer|confirm|approve|merge|deploy|uninstall|format",
  "enviar|pagar|comprar|publicar|postar|excluir|apagar|eliminar|borrar|remover|confirmar|aprovar|aprobar|transferir",
  "envoyer|payer|acheter|publier|supprimer|effacer|confirmer|approuver",
  "senden|absenden|bezahlen|zahlen|kaufen|veröffentlichen|löschen|entfernen|bestätigen|genehmigen|überweisen",
  "invia|paga|acquista|compra|pubblica|elimina|cancella|conferma|approva",
  "verzenden|versturen|betalen|kopen|publiceren|verwijderen|bevestigen|goedkeuren",
  "kirim|bayar|beli|terbitkan|hapus|konfirmasi|setujui",
  "gönder|öde|satın al|yayınla|sil|onayla",
  "wyślij|zapłać|kup|opublikuj|usuń|potwierdź|zatwierdź",
  "отправить|оплатить|купить|опубликовать|удалить|подтвердить|одобрить",
];
const CJK_COSTLY =
  "送信|支払|購入|公開|投稿|削除|承認|보내기|전송|결제|구매|게시|삭제|승인|发送|付款|支付|购买|发布|删除|批准";
const COSTLY_WORDS = new RegExp(`(?:^|[^\\p{L}])(?:${LATIN_COSTLY.join("|")})(?![\\p{L}])|${CJK_COSTLY}`, "iu");

export const costlyElement = (name: string) => COSTLY_WORDS.test(name);
