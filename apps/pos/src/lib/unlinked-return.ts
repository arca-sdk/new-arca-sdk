/**
 * Whether goods given back without their sale may go out as a nota de
 * crédito that cites a period of sales instead of a factura (see
 * createUnlinkedReturn). Off until the business's accountant confirms it:
 * RG 4540/2019 art. 3 lets a nota de crédito cite the period it adjusts,
 * but asks for the factura itself when it adjusts a difference in price or
 * quantity, and does not say which of the two a return is.
 *
 * While off, these goods go out as a devolución sin factura only: the
 * return screen and an exchange do not offer the nota de crédito, and the
 * server refuses one.
 *
 * Before turning it on, two things its review found have to be closed:
 * - A nota de crédito and a devolución asked at the same moment under one
 *   key can both be recorded: the nota de crédito's claim does not see a
 *   devolución recorded after its first lookup (see createUnlinkedReturn).
 *   Both kinds need one claim taken in one transaction.
 * - In an exchange, once the nota de crédito is out the factura can still
 *   be charged with another class or receiver. They have to stay as the
 *   nota de crédito was sent, after a reload too.
 */
export const UNLINKED_CREDIT_NOTE_ENABLED: boolean = false;
