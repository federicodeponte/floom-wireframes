import { customAlphabet } from 'nanoid';

// URL-friendly alphabet, no look-alikes.
const alphabet = '23456789abcdefghjkmnpqrstuvwxyz';
const nano = customAlphabet(alphabet, 10);

export const newAppId = () => `app_${nano()}`;
export const newRunId = () => `run_${nano()}`;
export const newSecretId = () => `sec_${nano()}`;
export const newVersionId = () => `ver_${nano()}`;
export const newFolderId = () => `fld_${nano()}`;
export const newWorkspaceId = () => `ws_${nano()}`;
export const newDocumentId = () => `doc_${nano()}`;
export const newOAuthProviderId = () => `oap_${nano()}`;
export const newOAuthConnectionId = () => `oac_${nano()}`;
export const newFeedbackId = () => `fb_${nano()}`;
export const newHubEntryId = () => `hub_${nano()}`;
export const newWorkflowId = () => `wf_${nano()}`;
export const newWorkflowRunId = () => `wfr_${nano()}`;
export const newVoteId = () => `vot_${nano()}`;
export const newCommentId = () => `cmt_${nano()}`;
export const newUserId = () => `usr_${nano()}`;
export const newWebhookId = () => `wh_${nano()}`;
export const newAlertId = () => `alt_${nano()}`;
export const newAppConnectionId = () => `acn_${nano()}`;
