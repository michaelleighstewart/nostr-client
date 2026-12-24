import React, { useState, useEffect } from 'react';
import { SimplePool } from 'nostr-tools';
import { encryptMessage } from '../utils/messageUtils';
import { publishEvent, signEvent, toPubkey } from '../utils/relayPool';
import { loadMetadata } from '../utils/metadataLoader';
import { showCustomToast } from './CustomToast';
import { ChatBubbleLeftRightIcon } from '@heroicons/react/24/solid';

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

      showCustomToast("Message sent successfully!", "success");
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
    <div
      className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="card w-96 max-w-full p-5 shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mt-3 text-center">
          <ChatBubbleLeftRightIcon className="mx-auto h-[64px] w-[64px] text-violet-600" />
          <div className="mt-2 px-7 py-3">
            {initialRecipientNpub ? (
              recipientInfo && (
                <div className="mt-2 flex items-center justify-center pb-[32px]">
                  {recipientInfo.picture && (
                    <img
                      src={recipientInfo.picture}
                      alt={recipientInfo.name || "Recipient"}
                      className="w-[64px] h-[64px] rounded-full object-cover mr-2"
                    />
                  )}
                  <span className="text-white">{recipientInfo.name || "Unknown"}</span>
                </div>
              )
            ) : (
              <>
                <input
                  type="text"
                  value={recipientNpub}
                  onChange={handleRecipientChange}
                  placeholder="Recipient's npub"
                  className="input-field mt-1"
                />
                {recipientInfo && (
                  <div className="mt-2 flex items-center">
                    {recipientInfo.picture && (
                      <img
                        src={recipientInfo.picture}
                        alt={recipientInfo.name || "Recipient"}
                        className="w-8 h-8 rounded-full object-cover mr-2"
                      />
                    )}
                    <span className="text-white">{recipientInfo.name || "Unknown"}</span>
                  </div>
                )}
              </>
            )}
            <textarea
              value={messageContent}
              onChange={(e) => setMessageContent(e.target.value)}
              placeholder="Message content"
              className="input-field mt-1"
              rows={4}
            />
          </div>
          <div className="items-center px-4 py-3 space-y-3">
            <button
              onClick={handleSendMessage}
              disabled={isSending}
              className="btn-primary w-full disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSending ? 'Sending...' : 'Send'}
            </button>
            <button
              onClick={onClose}
              className="btn-secondary w-full"
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default NewMessageDialog;