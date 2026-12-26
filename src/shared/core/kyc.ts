/** REPLACE LATER: a real KYC provider implements this on the server. See server/kyc.js. */
export type KycState = 'none' | 'review' | 'verified' | 'rejected';
export interface KycItem { label: string; state: 'Verified' | 'In review' | 'Pending' | 'Rejected' }
