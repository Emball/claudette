// Index and scan compressed library records one at a time, off the search page's UI thread.
importScripts('library_data.js', 'library_store.js', 'library_legacy.js', 'library_legacy_graph.js');

let chats = [];
let detector;
let links;
let unreadable = 0;

self.onmessage = async ({ data }) => {
  try {
    switch (data.type) {
      case 'start':
        chats = data.chats;
        break;
      case 'anchors':
      case 'scan': {
        let messages;
        try {
          messages = await decodeLibraryMessages(data.archive);
        } catch (error) {
          if (data.type === 'anchors') {
            unreadable++;
            console.warn('[legacy chains] unreadable archive:', chats[data.offset].uuid, error.message);
          }
          break;
        }
        const chat = chats[data.offset];
        if (data.type === 'anchors') chat.legacyAnchors = legacyAnchors(messages);
        else {
          const turns = messages.filter(message => message.sender === 'human' || message.sender === 'assistant');
          for (const [turn, message] of turns.entries()) {
            if (message.sender === 'human') detector.scan(chat, legacyPasteText(message), turn);
          }
        }
        break;
      }
      case 'prepare':
        detector = legacyDetector(chats);
        break;
      case 'finish':
        links = detector.edges;
        detector = null;
        for (const chat of chats) delete chat.legacyAnchors;
        self.postMessage({ type: 'scanned' });
        return;
      case 'review': {
        const groups = reviewLegacyLinks(links, chats, data.chains)
          .map(group => group.map(archiveChatKey));
        self.postMessage({ type: 'complete', groups, unreadable, signature: data.signature });
        return;
      }
    }
    self.postMessage({ type: 'advance' });
  } catch (error) {
    self.postMessage({ type: 'failed', error: error.message });
  }
};
