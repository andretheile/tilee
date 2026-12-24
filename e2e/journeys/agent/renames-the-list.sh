#!/bin/sh
# The builder is asked to rename the list: a change to a tile that is in use.
set -e
sed -i 's/"title": "Todo"/"title": "Shopping"/' widgets/todo/widget.json
echo 'It is called Shopping now.'
