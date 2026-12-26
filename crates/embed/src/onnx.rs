//! One setting in the model's file, which it comes without: that the runtime may multiply its 8-bit weights as they are.
//! Without it, each run makes floating-point numbers of all of them first, which takes five times as long as a search.
//!
//! The file is a message of Protocol Buffers, of which three fields matter here. All others go through as they are.

use anyhow::{Context as _, Result, ensure};

/// `ModelProto.graph`, `GraphProto.node`, `NodeProto.op_type` and `NodeProto.attribute`.
const GRAPH: u64 = 7;
const NODE: u64 = 1;
const OPERATION: u64 = 4;
const ATTRIBUTE: u64 = 5;

/// `accuracy_level = 4`, 8-bit numbers on both sides, as an `AttributeProto`: `name` (1), `i` (3) and `type` (20), an integer.
const IN_BYTES: &[u8] = b"\x0a\x0eaccuracy_level\x18\x04\xa0\x01\x02";

/// The same model, in which every multiplication by 8-bit weights is done in 8 bits.
pub fn in_bytes(model: &[u8]) -> Result<Vec<u8>> {
    let mut changed = 0;
    let model = each(model, GRAPH, |graph| {
        each(graph, NODE, |node| {
            let mut node = node.to_vec();
            if fields(&node)?.iter().any(|field| field.number == OPERATION && field.content == b"MatMulNBits") {
                put(&mut node, ATTRIBUTE, IN_BYTES);
                changed += 1;
            }
            Ok(node)
        })
    })?;
    ensure!(changed > 0, "the model has no multiplication by 8-bit weights");
    Ok(model)
}

struct Field<'a> {
    number: u64,
    /// All of it, as it stands.
    whole: &'a [u8],
    /// What is in it, when it is a message, a text or bytes.
    content: &'a [u8],
}

/// The message with each field of this number made anew.
fn each(message: &[u8], number: u64, mut anew: impl FnMut(&[u8]) -> Result<Vec<u8>>) -> Result<Vec<u8>> {
    let mut made = Vec::with_capacity(message.len());
    for field in fields(message)? {
        if field.number == number { put(&mut made, number, &anew(field.content)?) } else { made.extend(field.whole) }
    }
    Ok(made)
}

fn fields(message: &[u8]) -> Result<Vec<Field<'_>>> {
    let mut fields = Vec::new();
    let mut rest = message;
    while !rest.is_empty() {
        let from = rest;
        let key = number(&mut rest)?;
        let long = match key & 7 {
            0 => {
                number(&mut rest)?;
                0
            }
            1 => 8,
            2 => usize::try_from(number(&mut rest)?)?,
            5 => 4,
            _ => anyhow::bail!("the model's file is no ONNX model"),
        };
        let content;
        (content, rest) = rest.split_at_checked(long).context("the model's file ends too early")?;
        fields.push(Field { number: key >> 3, whole: &from[..from.len() - rest.len()], content });
    }
    Ok(fields)
}

fn number(from: &mut &[u8]) -> Result<u64> {
    let mut number = 0;
    for shift in (0..64).step_by(7) {
        let (byte, rest) = from.split_first().context("the model's file ends too early")?;
        *from = rest;
        number |= u64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Ok(number);
        }
    }
    anyhow::bail!("the model's file has a number that is too long")
}

fn put(into: &mut Vec<u8>, field: u64, content: &[u8]) {
    for mut number in [field << 3 | 2, content.len() as u64] {
        while number > 0x7f {
            into.push(number as u8 | 0x80);
            number >>= 7;
        }
        into.push(number as u8);
    }
    into.extend(content);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn message(fields: &[(u64, &[u8])]) -> Vec<u8> {
        let mut made = Vec::new();
        fields.iter().for_each(|(number, content)| put(&mut made, *number, content));
        made
    }

    #[test]
    fn only_the_multiplications_change() {
        let long = "a name of more than 127 letters ".repeat(8);
        let other = message(&[(OPERATION, b"Reshape"), (3, long.as_bytes())]);
        let mut before = vec![0x08, 0x0a];
        let graph = |multiplies: &[u8]| message(&[(NODE, &other), (NODE, multiplies), (2, b"x")]);
        let multiplies = message(&[(1, b"a"), (OPERATION, b"MatMulNBits")]);
        let after = [&multiplies[..], &message(&[(ATTRIBUTE, IN_BYTES)])].concat();
        let is = [&before[..], &message(&[(GRAPH, &graph(&after)), (8, b"end")])].concat();
        before.extend(message(&[(GRAPH, &graph(&multiplies)), (8, b"end")]));
        assert_eq!(in_bytes(&before).unwrap(), is);
        assert!(in_bytes(&message(&[(GRAPH, &message(&[(NODE, &other)]))])).is_err());
        assert!(in_bytes(&before[..before.len() - 1]).is_err());
        assert!(in_bytes(b"<html>").is_err());
    }
}
