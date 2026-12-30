//! What an operator asks about the server's own models.

use tilee_kit::{Commands, Failed, Order};

use crate::computers::expects;
use crate::store::{self, Has};

#[must_use]
pub fn commands() -> Commands {
    let commands = Commands::new().at(
        "model-computer",
        "Print a code with which a computer becomes one that has an AI model for this server, valid once and for an hour: `tilee-ai <code>` on that computer. The same as \
         \"Add a model\" on the page, but that everybody here may use the model then, until an administrator says otherwise.",
        model_computer,
    );
    commands.at("model-computer show", "The names of the computers that have an AI model for this server, one on each line.", shown)
}

async fn model_computer(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let kit = order.kit.clone();
    let expected = order.kit.change_all(move |everyone| expects(&kit, everyone, None)).await?;
    order.out(expected.code);
    Ok(())
}

async fn shown(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    for model in order.kit.look_at_all(|everyone| Ok(store::all(everyone)?)).await? {
        if let Has::Computer { name, .. } = model.has {
            order.out(name);
        }
    }
    Ok(())
}
