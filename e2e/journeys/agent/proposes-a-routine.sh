#!/bin/sh
# The assistant is asked for something regular: it proposes a routine, which waits for the person's yes.
# Its runs do what adds-milk.sh does.
exec node bin/board routine add --title 'Milk every hour' --every 60 --widget todo \
  --prompt 'Put milk on the list. [fake:run /opt/journeys/adds-milk.sh]'
