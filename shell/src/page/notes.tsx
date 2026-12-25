// Puts the notes where the page shows them: the card in the gallery for whoever took the tile Memory off their board.

import { client } from '../board-client.ts';
import { memoryCard, PutMemoryBack } from '../components/MemoryCard.tsx';
import { ownCards } from '../components/OwnCards.tsx';

ownCards.add({ key: 'memory', ...memoryCard, Actions: (props) => <PutMemoryBack {...props} client={client} /> });
