/**
 * What the browser layer tells its callers about a result beside the result itself. Symbols, so none of
 * it is ever recorded, sent to a model or mistaken for page content; spreading a result keeps them.
 */
/** The address of every document a result shows something of, for the site rules. */
export const SEEN_AT = Symbol.for("rove.seenAt");
/** On a call's arguments: the pattern of the Ask rule the user approved it for. */
export const APPROVED_FOR = Symbol.for("rove.approvedFor");
/** On a call's arguments: which reply of the model it was decided in. Calls of one reply were decided before any
 *  of them had a result, so they cannot count on what those results say. */
export const IN_REPLY = Symbol.for("rove.inReply");
/** The address of the link a click landed on. */
export const LINK = Symbol.for("rove.link");
/** A tab the page itself opened, known for certain: one Rove may read without being asked to. */
export const OPENED_BY_PAGE = Symbol.for("rove.openedByPage");
/** Results of other sessions this one carries. They leave the session's mail with the record of this result. */
export const HANDED_OVER = Symbol.for("rove.handedOver");

/** A control given the way a snapshot lists it, button "Send order" or "Send order", instead of by ref. */
export const NAMED_REF = /^\s*(?:([a-z]{1,30})\s+)?"([\s\S]{1,240})"\s*$/i;
export const isNamedRef = (value: unknown): value is string => typeof value === "string" && NAMED_REF.test(value);
