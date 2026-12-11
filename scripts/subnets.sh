# The arithmetic of the workspaces' subnets, as a unit of its own:
# scripts/lib.sh sources it, and provisioner/test/subnets.test.ts tests it alone. Not meant to be run
# on its own.
#
# Every function here is pure: it reads its arguments and standard input, prints to standard output,
# says what is wrong on standard error, and asks nobody (no docker, no ip). Addresses are IPv4 only;
# a line that is not an IPv4 subnet (an IPv6 one, say) is no subnet for these functions. Written for
# bash 3.2 as well (macOS), with nothing but bash and sort.

# The helpers below set variables instead of printing, so that a loop over many subnets starts no
# subshell for each: SUBNET_INT for an address, SUBNET_FIRST and SUBNET_LAST for a subnet.

# Sets SUBNET_INT to the address a.b.c.d as a number from 0 to 2^32-1. Fails for anything else (no
# leading zeros).
_subnet_ipv4() {
  local octet='(0|[1-9][0-9]{0,2})'
  local re="^$octet\\.$octet\\.$octet\\.$octet\$"
  [[ "${1:-}" =~ $re ]] || return 1
  ((BASH_REMATCH[1] <= 255 && BASH_REMATCH[2] <= 255 && BASH_REMATCH[3] <= 255 && BASH_REMATCH[4] <= 255)) || return 1
  SUBNET_INT=$(((BASH_REMATCH[1] << 24) | (BASH_REMATCH[2] << 16) | (BASH_REMATCH[3] << 8) | BASH_REMATCH[4]))
}

# Sets SUBNET_FIRST and SUBNET_LAST to the first and last address of the subnet $1 (a.b.c.d/n, or
# a.b.c.d for one address), as numbers, with the host bits taken off the address, as the kernel and
# Docker read a route or a subnet. Fails for anything else.
_subnet_span() {
  local cidr="${1:-}" address prefix size
  if [[ "$cidr" == */* ]]; then
    address="${cidr%/*}"
    prefix="${cidr#*/}"
    [[ "$prefix" =~ ^(0|[1-9][0-9]?)$ ]] || return 1
    ((prefix <= 32)) || return 1
  else
    address="$cidr"
    prefix=32
  fi
  _subnet_ipv4 "$address" || return 1
  size=$((1 << (32 - prefix)))
  SUBNET_FIRST=$((SUBNET_INT - SUBNET_INT % size))
  SUBNET_LAST=$((SUBNET_FIRST + size - 1))
}

# The number $1 as the address a.b.c.d.
int_to_ipv4() {
  local n="$1"
  echo "$(((n >> 24) & 255)).$(((n >> 16) & 255)).$(((n >> 8) & 255)).$((n & 255))"
}

# "<first> <last>" of the subnet $1, which must be written as a network (its host bits 0, a prefix
# from 0 to 32): the form a setting must have.
cidr_bounds() {
  local cidr="${1:-}"
  [[ "$cidr" == */* ]] || return 1
  _subnet_span "$cidr" || return 1
  ((SUBNET_INT == SUBNET_FIRST)) || return 1
  echo "$SUBNET_FIRST $SUBNET_LAST"
}

# The size of a block as a prefix length, from 28 or /28; empty when it is not a number.
block_prefix() {
  local size="${1#/}"
  [[ "$size" =~ ^(0|[1-9][0-9]?)$ ]] || return 1
  echo "$size"
}

# The first <count> blocks of size /<size> inside <range> that overlap
# none of the subnets on standard input (one per line, a.b.c.d/n; other lines are ignored), in the
# order of the range, one per line as a.b.c.d/n; fewer when fewer are free.
#
#   free_blocks <range> <size> <count>
#
# Exit code 1 when no block is free (the range is full; it says so), 2 when the range is not a
# network written as a.b.c.d/n, the size is not from the range's own prefix to 29 (a workspace's
# network needs three addresses besides the network's and the broadcast address, so at least /29),
# or the count is not a number from 1.
free_blocks() {
  local range="${1:-}" size bounds first last block candidate line start end count found=0
  bounds="$(cidr_bounds "$range")" || {
    echo "the range \"$range\" is not a network written as a.b.c.d/n with its host bits 0, such as 10.84.0.0/16" >&2
    return 2
  }
  first="${bounds% *}"
  last="${bounds#* }"
  size="$(block_prefix "${2:-}")" || {
    echo "the size of a block \"${2:-}\" is not a prefix length such as 28" >&2
    return 2
  }
  if ((size < ${range#*/} || size > 29)); then
    echo "the size of a block, /$size, must be from the range's own /${range#*/} to /29" >&2
    return 2
  fi
  count="${3:-1}"
  [[ "$count" =~ ^[1-9][0-9]{0,4}$ ]] || {
    echo "the number of blocks \"$count\" is not a number from 1" >&2
    return 2
  }
  block=$((1 << (32 - size)))
  local taken=()
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line//[[:space:]]/}"
    [[ -n "$line" ]] || continue
    _subnet_span "$line" || continue
    taken+=("$SUBNET_FIRST $SUBNET_LAST")
  done
  # The range's start is a multiple of the block (its prefix is at most the block's), so every
  # candidate is too: one sweep over the taken subnets in the order of their starts. Every block that
  # ends before the next taken subnet starts is free (the taken ones before it all end before it);
  # a taken subnet that overlaps the candidate moves it past its end.
  candidate="$first"
  if [[ ${#taken[@]} -gt 0 ]]; then
    while read -r start end; do
      while ((found < count && candidate + block - 1 <= last && candidate + block - 1 < start)); do
        echo "$(int_to_ipv4 "$candidate")/$size"
        found=$((found + 1))
        candidate=$((candidate + block))
      done
      ((found < count && candidate <= last)) || break
      ((end < candidate)) && continue
      candidate=$(((end / block + 1) * block))
      ((candidate <= last)) || break
    done < <(printf '%s\n' "${taken[@]}" | sort -n -k1,1)
  fi
  while ((found < count && candidate + block - 1 <= last)); do
    echo "$(int_to_ipv4 "$candidate")/$size"
    found=$((found + 1))
    candidate=$((candidate + block))
  done
  if ((found == 0)); then
    echo "the range $range is full: no block of /$size is free, every one overlaps a subnet of a Docker network on this machine" >&2
    return 1
  fi
}

# The first free block, as free_blocks gives it (its exit codes too).
#
#   choose_block <range> <size>
choose_block() {
  free_blocks "${1:-}" "${2:-}" 1
}

# The routes on standard input ("<subnet> <device>" lines, as parse_ip_route
# prints them) that overlap the range $1 and are not Docker's own, one per line as
# "<subnet> dev <device>". A route is Docker's own when it is exactly the subnet of a Docker network
# on the machine, given as the further arguments (the kernel's route of a Docker bridge is its
# subnet). Prints nothing when none does; always ends with exit code 0, unless the range is not a
# subnet (exit code 2).
route_conflicts() {
  local range="${1:-}" first last subnet start end device
  shift || true
  _subnet_span "$range" || {
    echo "the range \"$range\" is not a subnet" >&2
    return 2
  }
  first="$SUBNET_FIRST"
  last="$SUBNET_LAST"
  # The Docker networks' subnets, as spans between two spaces, for a match of a whole span.
  local own=" "
  for subnet in "$@"; do
    _subnet_span "$subnet" || continue
    own="$own$SUBNET_FIRST-$SUBNET_LAST "
  done
  while read -r subnet device _ || [[ -n "${subnet:-}" ]]; do
    [[ -n "${subnet:-}" ]] || continue
    _subnet_span "$subnet" || continue
    start="$SUBNET_FIRST"
    end="$SUBNET_LAST"
    ((end < first || start > last)) && continue
    [[ "$own" != *" ${start}-${end} "* ]] || continue
    echo "$subnet dev ${device:--}"
  done
  return 0
}

# What `ip -4 route` prints, on standard input, as "<subnet> <device>" lines: one per route of the
# kind that carries packets somewhere (unicast, and blackhole, unreachable, prohibit and throw, which
# a more specific route would get round), without the default route. An address without /n is a
# route to that one address (/32).
parse_ip_route() {
  local line words dest device i
  while IFS= read -r line || [[ -n "$line" ]]; do
    read -r -a words <<<"$line" || true
    [[ ${#words[@]} -gt 0 ]] || continue
    i=0
    case "${words[0]}" in
      default | local | broadcast | multicast | anycast) continue ;;
      unicast | blackhole | unreachable | prohibit | throw | nat) i=1 ;;
    esac
    dest="${words[$i]:-}"
    [[ -n "$dest" && "$dest" != default ]] || continue
    [[ "$dest" == */* ]] || dest="$dest/32"
    device=""
    while ((i + 1 < ${#words[@]})); do
      if [[ "${words[$i]}" == dev ]]; then
        device="${words[$((i + 1))]}"
        break
      fi
      i=$((i + 1))
    done
    echo "$dest ${device:--}"
  done
}
