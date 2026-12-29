//! What an operator asks about the server's own model.

use tilee_kit::{Commands, Failed, Order};

use crate::computer::expects;
use crate::store;

#[must_use]
pub fn commands() -> Commands {
    let commands = Commands::new().at(
        "model-computer",
        "Print a code with which a computer becomes the one that has the server's own AI, valid once and for an hour: `tilee-ai <code>` on that computer. The same as \
         \"Connect a computer\" on the page, but that everybody here may use the AI then, until an administrator says otherwise.",
        model_computer,
    );
    commands.at("model-computer show", "The name of the computer that has the server's own AI, if one was connected.", shown)
}

async fn model_computer(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    if order.env.get("MODEL_URL").is_some() {
        return Err(Failed::because("MODEL_URL says already what has this server's model"));
    }
    let kit = order.kit.clone();
    let expected = order.kit.change_all(move |everyone| expects(&kit, everyone, None)).await?;
    order.out(expected.code);
    Ok(())
}

async fn shown(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    if let Some(has) = order.kit.look_at_all(|everyone| Ok(store::now(everyone)?)).await? {
        order.out(has.name);
    }
    Ok(())
}
