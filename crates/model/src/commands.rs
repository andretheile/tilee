//! What an operator asks about the server's own models.

use serde_json::{Value, json};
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
    commands.at("model-computer show", "The names of the computers that have an AI model for this server, one on each line.", shown).at(
        "models",
        "The AI models of this server, as JSON for a program: what people call each, what has it, whether everybody here may use it, and whether it is there yet.",
        models,
    )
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

async fn models(order: Order) -> Result<(), Failed> {
    let [] = order.words()?;
    let all = order.kit.look_at_all(|everyone| Ok(store::all(everyone)?)).await?;
    let all = all.into_iter().map(|model| {
        let (on, computer) = match model.has {
            Has::Program => ("program", None),
            Has::Computer { name, .. } => ("computer", Some(name)),
            Has::Provider(_) => ("provider", None),
        };
        let name = model.title.or_else(|| Some(model.serves.as_ref()?.name.to_string()));
        json!({ "name": name, "on": on, "computer": computer, "everyone": !model.for_chosen, "there": model.serves.is_some_and(|serves| serves.context.is_some()) })
    });
    order.out(all.collect::<Value>());
    Ok(())
}
