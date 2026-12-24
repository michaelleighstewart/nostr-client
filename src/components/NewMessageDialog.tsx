import React, { useState, useEffect } from 'react';
import { SimplePool } from 'nostr-tools';
import { encryptMessage } from '../utils/messageUtils';
import { publishEvent, signEvent, toPubkey } from '../utils/relayPool';
import { loadMetadata } from '../utils/metadataLoader';
import { showCustomToast } from './CustomToast';
import { Avatar, Dialog } from './ui';

interface NewMessageDialogProps {
  isOpen: boolean;
  onClose: () => void;
  pool: SimplePool | null;
  nostrExists: boolean | null;
  keyValue: string;
  initialRecipientNpub?: string;
}

interface UserInfo {
  name: string;
  picture: string;
}

const NewMessageDialog: React.FC<NewMessageDialogProps> = ({ isOpen, onClose, pool, nostrExists, keyValue, initialRecipientNpub }) => {
  const [recipientNpub, setRecipientNpub] = useState('');
  const [messageContent, setMessageContent] = useState('');
  const [isSending, setIsSending] = useState(false);
  const [recipientInfo, setRecipientInfo] = useState<UserInfo | null>(null);

  useEffect(() => {
    if (initialRecipientNpub) {
      setRecipientNpub(initialRecipientNpub);
      fetchUserMetadata(initialRecipientNpub);
    }
  }, [initialRecipientNpub]);

  const fetchUserMetadata = async (npub: string) => {
    if (!pool) return;

    try {
      const pubkey = toPubkey(npub);
      if (!pubkey) return;
      const metadata = (await loadMetadata(pool, [pubkey]))[pubkey];
      setRecipientInfo(metadata ? { name: metadata.name || '', picture: metadata.picture || '' } : null);
    } catch (error) {
      console.error('Error fetching user metadata:', error);
    }
  };

  const handleRecipientChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const newNpub = e.target.value;
    setRecipientNpub(newNpub);
    if (newNpub.startsWith('npub1')) {
      fetchUserMetadata(newNpub);
    } else {
      setRecipientInfo(null);
    }
  };

  const handleSendMessage = async () => {
    if (!pool || !recipientNpub || !messageContent.trim()) return;

    setIsSending(true);

    try {
      const recipientPubkey = toPubkey(recipientNpub.trim());
      if (!recipientPubkey) {
        showCustomToast("That isn't a valid npub", "error");
        return;
      }
      const encryptedContent = await encryptMessage(recipientPubkey, messageContent, nostrExists, keyValue);
      await publishEvent(pool, await signEvent({
        kind: 4,
        created_at: Math.floor(Date.now() / 1000),
        tags: [['p', recipientPubkey]],
        content: encryptedContent,
      }, nostrExists, keyValue));

      showCustomToast("Message sent", "success");
      onClose();
      setRecipientNpub('');
      setMessageContent('');
      setRecipientInfo(null);
    } catch (error) {
      console.error('Error sending message:', error);
      showCustomToast("Failed to send message", "error");
    } finally {
      setIsSending(false);
    }
  };

  if (!isOpen) return null;

  return (
    <Dialog title="New message" onClose={onClose}>
      <form onSubmit={event => { event.preventDefault(); handleSendMessage(); }}>
        {!initialRecipientNpub && (
          <input
            value={recipientNpub}
            onChange={handleRecipientChange}
            placeholder="Who to? Paste their npub"
            aria-label="Recipient's npub"
            className="input-field mb-3"
            autoFocus
          />
        )}
        {recipientInfo && (
          <div className="flex items-center gap-3 mb-3">
            <Avatar src={recipientInfo.picture} name={recipientInfo.name} />
            <span className="text-sm font-semibold text-white truncate">{recipientInfo.name || 'Unknown'}</span>
          </div>
        )}
        <textarea
          value={messageContent}
          onChange={(e) => setMessageContent(e.target.value)}
          placeholder="Message"
          aria-label="Message"
          className="input-field resize-none"
          rows={4}
        />
        <div className="flex justify-end gap-2 mt-4">
          <button type="button" onClick={onClose} className="btn-ghost text-sm px-4 py-2">Cancel</button>
          <button type="submit" disabled={isSending || !recipientNpub.trim() || !messageContent.trim()} className="btn-primary text-sm disabled:opacity-50">
            {isSending ? 'Sending...' : 'Send'}
          </button>
        </div>
      </form>
    </Dialog>
  );
};

export default NewMessageDialog;