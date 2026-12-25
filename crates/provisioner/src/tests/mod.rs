//! The whole provisioner on a machine with the repository's own scripts. What is decided about jobs alone, without a
//! machine, has its tests at the desk.

mod hub;
mod world;

use serde_json::{Value, json};

use self::hub::{TOKEN, id, workspace_token};
use self::world::{World, until};
use crate::commands::run_command;
use crate::machine::volumes_of;

const DAY_ON: &str = "2026-11-28T12:00:00.000Z";

fn volumes(handle: &str) -> Vec<String> {
    let mut names = volumes_of(&handle.try_into().unwrap()).to_vec();
    names.sort();
    names
}

/// The steps of a job in the order in which the hub heard them.
fn steps(world: &World, job: usize) -> Vec<Value> {
    world.hub.told(job).into_iter().filter_map(|told| told.get("step").cloned()).collect()
}

// ---------------------------------------------------------------- making one

#[tokio::test]
async fn a_workspace_is_made_by_the_script_with_nothing_from_the_hub_but_its_handle_and_token() {
    let world = World::new(&[]).await;
    let job = world.hub.queue("create", "ann");
    assert_eq!(world.end(job).await, ("ok".into(), "Made the workspace: board-ws-ann started, with its network and four volumes.".into()));
    assert_eq!(steps(&world, job), ["accepted", "network", "volumes", "prepare", "start"]);
    let end = world.hub.end(job).unwrap();
    assert_eq!(end["image"], world.docker.container("ann")["image"]);
    assert_eq!(
        (world.docker.has("containers"), world.docker.has("networks"), world.docker.has("volumes")),
        (vec!["board-ws-ann".into()], vec!["board-ws-ann".into()], volumes("ann"))
    );

    let calls = world.docker.calls();
    let runs: Vec<_> = calls.iter().filter(|call| call["args"][0] == "run").collect();
    assert_eq!(runs.len(), 2);
    for run in runs {
        // No image is ever fetched, whatever its name says.
        assert!(run["args"].to_string().contains(r#""--pull","never""#));
    }
    let token = workspace_token(1);
    for call in &calls {
        assert!(!call["args"].to_string().contains(&token) && !call["env"].to_string().contains(&token) && !call["args"].to_string().contains(&id(job)));
        let ours = ["PATH", "HOME", "TMPDIR", "LANG", "DOCKER_HOST", "DOCKER_CONFIG", "PWD", "OLDPWD", "SHLVL", "_"];
        let foreign: Vec<_> = call["env"].as_object().unwrap().keys().filter(|name| !ours.contains(&&***name) && !name.starts_with("BOARD_")).collect();
        assert!(foreign.is_empty(), "{foreign:?}");
    }
    assert!(calls.iter().any(|call| call["stdin"].as_str().is_some_and(|input| input.contains(&token))));
    assert!(!world.log().contains(&token) && !world.log().contains(TOKEN));

    // The hub hears at once what there is now.
    let inventory = until("the new inventory", || world.hub.knows().inventories.last().filter(|all| all["workspaces"] != json!([])).cloned()).await;
    let ann = json!({ "handle": "ann", "running": true, "managed": true, "memory": 1536 << 20, "deleteAt": null, "sleep": true });
    let capacity = json!({ "maxWorkspaces": 8, "workspaces": 1, "memoryBudget": 12_u64 << 30, "memoryCommitted": 1536 << 20 });
    assert_eq!(inventory, json!({ "machine": "main", "workspaces": [ann], "capacity": capacity }));
}

#[tokio::test]
async fn one_is_made_again_on_what_is_there_of_it() {
    let world = World::new(&[]).await;
    world.makes("ann").await;
    let first = world.docker.read();
    world.makes("ann").await;
    let second = world.docker.read();
    assert_eq!((&first["volumes"], &first["networks"]["board-ws-ann"]["id"]), (&second["volumes"], &second["networks"]["board-ws-ann"]["id"]));
    assert_ne!(first["containers"]["board-ws-ann"]["id"], second["containers"]["board-ws-ann"]["id"]);
}

#[tokio::test]
async fn whatever_has_a_workspaces_name_and_not_this_machines_label_is_left_alone() {
    let world = World::new(&[]).await;
    world.docker.has_container("board-ws-ann", json!({ "board.workspace": "ann", "board.provisioned": "another" }));
    world.docker.has_container("board-prep-bob", json!({}));
    world.docker.change(|machine| {
        machine["networks"]["board-ws-cyd"] = json!({ "id": "e".repeat(64), "name": "board-ws-cyd", "labels": {}, "containers": [], "subnet": null });
        machine["volumes"]["board-ws-dan-db"] = json!({ "name": "board-ws-dan-db", "labels": { "board.workspace": "dan" }, "createdAt": "then" });
    });
    let before = world.docker.read();
    for (handle, what) in [("ann", "container board-ws-ann"), ("bob", "container board-prep-bob"), ("cyd", "network board-ws-cyd"), ("dan", "volume board-ws-dan-db")] {
        let expected = format!("the {what} exists without the label board.provisioned=main: made by hand or by another provisioner, so it is left alone.");
        assert_eq!(world.fails("create", handle, "exists_unmanaged").await, expected);
    }
    assert_eq!(world.docker.read(), before);
}

#[tokio::test]
async fn one_more_is_made_only_where_there_is_room_an_image_and_the_hub() {
    let world = World::new(&[("PROVISION_MAX_WORKSPACES", "3"), ("PROVISION_MEMORY_BUDGET", "4g"), ("PROVISION_SLEEP", "off")]).await;
    world.docker.fault("lsFails", json!(true));
    assert!(world.fails("create", "ann", "docker_error").await.starts_with("Docker could not be asked: docker container inspect failed: Cannot connect to the Docker daemon"));
    world.docker.fault("lsFails", json!(null));

    let images = world.docker.read()["images"].take();
    world.docker.change(|machine| machine["images"] = json!({}));
    assert!(world.fails("create", "ann", "image_missing").await.starts_with("The image board-workspace:latest is not on this machine; the provisioner never pulls one."));
    world.docker.change(|machine| machine["images"] = images);
    world.docker.change(|machine| machine["containers"]["board-hub"]["running"] = false.into());
    assert_eq!(world.fails("create", "ann", "hub_missing").await, "The hub's container board-hub is not running.");
    world.docker.change(|machine| machine["containers"]["board-hub"]["running"] = true.into());

    // One made by hand counts too, and one without a limit like one that is made here. The limits count also for those
    // that are stopped, where none is ever started.
    world.docker.has_workspace("ben");
    world.docker.change(|machine| machine["containers"]["board-ws-ben"]["running"] = false.into());
    world.makes("ann").await;
    let message = "The memory limits of the 2 workspace containers that run (3 GiB) and this one (1.5 GiB) exceed PROVISION_MEMORY_BUDGET (4g).";
    assert_eq!(world.fails("create", "cyd", "memory_budget").await, message);
    // It is not counted twice when it is made again.
    world.makes("ann").await;
    world.docker.has_workspace("dan");
    assert_eq!(world.fails("create", "cyd", "full").await, "The machine holds 3 workspace containers (2 made by hand), and PROVISION_MAX_WORKSPACES is 3.");
}

#[tokio::test]
async fn where_the_script_stopped_says_what_went_wrong() {
    let world = World::new(&[("PROVISION_MACHINE", "second")]).await;
    for (fault, code, how) in [
        ("networkCreateFails", "docker_error", "1 at the step network"),
        ("prepFails", "prepare_failed", "1 at the step prepare"),
        ("runFails", "start_failed", "125 at the step start"),
    ] {
        world.docker.fault(fault, json!(true));
        let message = world.fails("create", "ann", code).await;
        assert!(message.starts_with(&format!("scripts/add-workspace ended with exit code {how}: ")), "{message}");
        world.docker.fault(fault, json!(null));
    }
    // Nothing that is this machine's was in the way of the next try.
    world.makes("ann").await;

    // Something is made by hand after the provisioner has looked and before the script does.
    world.docker.holds("container inspect -f");
    let job = world.hub.queue("create", "bob");
    world.docker.is_held().await;
    world.docker.has_container("board-ws-bob", json!({}));
    world.docker.lets_go();
    let (code, message) = world.end(job).await;
    assert_eq!(code, "exists_unmanaged", "{message}");
    assert!(message.starts_with("scripts/add-workspace found an object without the label board.provisioned=second and left everything alone: "), "{message}");
}

#[tokio::test]
async fn without_the_word_of_the_script_that_starts_it_none_is_made() {
    // Nobody has looked whether the range of addresses is free on the machine, and from inside its container this
    // program cannot.
    let world = World::new(&[("PROVISION_ROUTES_CHECKED", ""), ("PROVISION_SUBNETS", "10.99.0.0/16")]).await;
    world.docker.has_no_routes();
    let message = world.fails("create", "ann", "docker_error").await;
    assert!(message.contains("routes"), "{message}");
    assert!(world.docker.has("networks").is_empty());
}

// ---------------------------------------------------------------- removing one

#[tokio::test]
async fn a_removed_workspaces_volumes_go_when_their_days_are_over_and_nothing_else() {
    let world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
    world.makes("ann").await;
    world.makes("bob").await;
    let job = world.hub.queue("remove", "ann");
    let kept = "board-ws-ann-repo, board-ws-ann-home, board-ws-ann-db, board-ws-ann-files";
    let message = format!("Removed the container and the network of board-ws-ann. Kept {kept}; they are deleted on {DAY_ON} (board-provisioner keep ann keeps them).");
    assert_eq!(world.end(job).await, ("ok".into(), message));
    assert_eq!((world.docker.has("containers"), world.docker.has("networks")), (vec!["board-ws-bob".to_owned()], vec!["board-ws-bob".to_owned()]));
    assert_eq!(world.docker.has("volumes").len(), 8);
    until("the inventory with the day", || world.hub.knows().inventories.last().filter(|all| all.to_string().contains(DAY_ON)).cloned()).await;

    // Whoever had it is gone, so no other create takes what they left. The administrator may say that it is theirs.
    let refused = world.fails("create", "ann", "exists_unmanaged").await;
    assert!(refused.starts_with(&format!("The volumes of a removed workspace of ann wait to be deleted on {DAY_ON}, and a create never takes them back.")), "{refused}");

    world.it().round().await;
    assert_eq!(world.docker.has("volumes").len(), 8);
    // Of the four, one lost its label by hand, and one was made again.
    world.docker.change(|machine| {
        machine["volumes"]["board-ws-ann-db"]["labels"] = json!({});
        machine["volumes"]["board-ws-ann-files"]["createdAt"] = "2026-11-28T00:00:00Z".into();
    });
    world.days_pass(1).await;
    assert_eq!(world.docker.read()["deletedVolumes"], json!(["board-ws-ann-repo", "board-ws-ann-home"]));
    assert_eq!((world.state("deletions"), world.lines_of("volumes.kept").len()), (json!([]), 2));
    let status = world.says("status").await;
    assert!(status.contains(&format!("  2026-11-27T12:00:00.000Z removed ann by {}: container board-ws-ann, network board-ws-ann", id(job))), "{status}");
    assert!(status.contains(&format!("  {DAY_ON} deleted the volumes of ann (removed by {}): board-ws-ann-repo, board-ws-ann-home", id(job))), "{status}");
}

#[tokio::test]
async fn volumes_that_are_kept_belong_to_the_next_workspace_of_their_name() {
    let world = World::new(&[]).await;
    world.makes("ann").await;
    world.does("remove", "ann").await;
    let kept = "Kept the volumes of ann: they are no longer deleted. Remove the others by hand when they are not needed: docker volume rm board-ws-ann-repo board-ws-ann-home board-ws-ann-db board-ws-ann-files";
    assert_eq!(world.says("keep ann").await, kept);
    let ended = world.runs("keep ann").await;
    assert_eq!((ended.code, &*ended.err), (1, "No deletion of volumes of ann is pending."));
    world.makes("ann").await;
    world.days_pass(8).await;
    assert_eq!(world.docker.has("volumes"), volumes("ann"));
}

#[tokio::test]
async fn no_volume_goes_while_a_workspace_uses_it_or_removals_are_off() {
    let mut world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
    world.makes("ann").await;
    world.makes("bob").await;
    world.does("remove", "ann").await;
    world.does("remove", "bob").await;
    // Somebody made it again by hand.
    world.docker.has_container("board-ws-ann", json!({}));
    world.sets("PROVISION_REMOVE", "off");
    world.restarts().await;
    world.days_pass(2).await;
    assert_eq!(world.docker.has("volumes").len(), 8);
    assert!(
        world.says("status").await.contains("Volumes of bob wait to be deleted (due 2026-11-28T12:00:00.000Z), not while removals are off (PROVISION_REMOVE): board-ws-bob-repo")
    );
    world.sets("PROVISION_REMOVE", "on");
    world.restarts().await;
    world.it().round().await;
    assert_eq!((world.docker.has("volumes"), world.state("deletions")), (volumes("ann"), json!([])));
}

#[tokio::test]
async fn a_volume_that_docker_does_not_delete_is_tried_again_later() {
    let world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
    world.makes("ann").await;
    world.does("remove", "ann").await;
    world.docker.fails("volume rm board-ws-ann-home");
    world.days_pass(1).await;
    assert_eq!(world.docker.has("volumes"), ["board-ws-ann-home"]);
    assert_eq!(world.state("deletions")[0]["volumes"][0].get("deletingSince"), None);
    world.docker.fails("nothing");
    world.it().round().await;
    assert_eq!(world.docker.has("volumes"), ["board-ws-ann-home"]);
    world.days_pass(1).await;
    assert_eq!((world.docker.has("volumes").len(), world.state("deletions")), (0, json!([])));
    assert_eq!(world.state("taken").as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_deletion_can_be_taken_back_while_it_is_under_way() {
    for words in ["keep ann", "release-ownership ann"] {
        let world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
        world.makes("ann").await;
        world.does("remove", "ann").await;
        world.docker.holds("volume rm board-ws-ann-repo");
        let (said, ()) = tokio::join!(
            async {
                world.docker.is_held().await;
                let (said, ()) = tokio::join!(world.says(words), async {
                    until("the deletion is taken back", || (world.state("deletions") == json!([])).then_some(())).await;
                    world.docker.lets_go();
                });
                said
            },
            world.days_pass(1),
        );
        assert!(said.contains(" board-ws-ann-repo had been deleted already. Remove the others by hand when they are not needed: docker volume rm board-ws-ann-home board-ws-ann-db board-ws-ann-files"), "{said}");
        assert_eq!(world.docker.has("volumes").len(), 3);
        assert_eq!(world.state("taken")[1]["names"], json!(["board-ws-ann-repo"]));
    }
}

#[tokio::test]
async fn one_made_by_hand_is_removed_only_when_it_was_adopted_and_only_that_one() {
    let world = World::new(&[("PROVISION_REMOVES_PER_DAY", "10")]).await;
    world.docker.has_workspace("thea");
    let before = world.docker.read();
    let message = world.fails("remove", "thea", "not_managed").await;
    let refused =
        "the container board-ws-thea and the network board-ws-thea carries no label board.provisioned=main and was not adopted: a workspace made by hand is never removed.";
    assert_eq!(message, refused);
    assert_eq!(world.docker.read(), before);

    let adopted = world.says("adopt thea").await;
    assert!(adopted.starts_with("Adopted thea's workspace, its container 0002cccccccc: a remove job may now remove that container and the network board-ws-thea"), "{adopted}");
    assert_eq!(world.says("adopt thea").await, "thea's workspace is adopted already (its container 0002cccccccc).");
    assert!(world.fails("create", "thea", "exists_unmanaged").await.ends_with(" It was adopted, which lets a remove job remove it; a create job never makes it again."));
    // Another container under its name was adopted by nobody.
    world.docker.has_container("board-ws-thea", json!({ "board.workspace": "thea" }));
    assert_eq!(world.fails("remove", "thea", "not_managed").await, refused);
    assert_eq!(world.lines_of("workspace.adoption-ended"), [r#"handle=thea reason="its container was replaced by another container""#]);

    world.says("adopt thea").await;
    let (code, message) = world.does("remove", "thea").await;
    assert_eq!(code, "ok", "{message}");
    assert!(world.docker.has("containers").is_empty() && world.docker.has("networks").is_empty());
    assert_eq!((world.state("adopted"), world.state("deletions")[0]["volumes"][0]["label"].clone()), (json!([]), json!("board.workspace")));
}

#[tokio::test]
async fn an_adoption_ends_with_its_container_and_a_released_workspace_is_nobodys() {
    let world = World::new(&[]).await;
    world.docker.has_workspace("thea");
    world.says("adopt thea").await;
    world.docker.change(|machine| _ = machine["containers"].as_object_mut().unwrap().remove("board-ws-thea"));
    world.it().round().await;
    assert_eq!((world.state("adopted"), world.lines_of("workspace.adoption-ended")), (json!([]), vec![r#"handle=thea reason="its container is gone""#.to_owned()]));

    world.makes("ann").await;
    let released = "ann's workspace, made by this provisioner, now counts as made by hand: a remove job is refused for it and a create job never replaces it. board-provisioner adopt ann undoes this.";
    assert_eq!(world.says("release-ownership ann").await, released);
    world.fails("remove", "ann", "not_managed").await;
    world.fails("create", "ann", "exists_unmanaged").await;
    assert_eq!(world.says("adopt ann").await, "ann's workspace, made by this provisioner, is managed again.");
    world.makes("ann").await;
}

#[tokio::test]
async fn what_a_removal_took_is_written_down_however_it_ended() {
    let world = World::new(&[]).await;
    world.makes("ann").await;
    world.docker.fails("network rm");
    let job = world.hub.queue("remove", "ann");
    let (code, message) = world.end(job).await;
    assert_eq!(code, "docker_error");
    assert!(message.starts_with("scripts/remove-workspace ended with exit code 1: ") && message.ends_with(" Before that it removed container board-ws-ann."), "{message}");
    let taken = json!([{ "at": 1_795_780_800_000_i64, "kind": "removal", "handle": "ann", "job": id(job), "names": ["container board-ws-ann"] }]);
    assert_eq!((world.state("taken"), world.state("deletions")), (taken, json!([])));
}

// ---------------------------------------------------------------- when it is killed, and when it stops

#[tokio::test]
async fn a_kill_while_one_is_made_is_told_and_the_next_try_goes_on_with_what_is_there() {
    let mut world = World::new(&[]).await;
    world.docker.holds("run --detach");
    let job = world.hub.queue("create", "ann");
    world.docker.is_held().await;
    world.is_killed();
    assert!(!std::fs::read_to_string(world.state_file()).unwrap().contains("bw_"));
    world.docker.lets_go();
    world.starts();
    assert_eq!(world.end(job).await, ("docker_error".into(), "interrupted by a restart".into()));
    assert_eq!(steps(&world, job).len(), 5);
    let volumes = world.docker.read()["volumes"].take();
    world.makes("ann").await;
    assert_eq!(world.docker.read()["volumes"], volumes);
}

#[tokio::test]
async fn a_kill_during_a_removal_hides_nothing_that_it_took() {
    // After the container had gone, and once more after the network had: by then both have been made again by hand.
    for (call, took) in [("network rm", vec!["container board-ws-ann"]), ("volume inspect", vec!["container board-ws-ann", "network board-ws-ann"])] {
        let mut world = World::new(&[]).await;
        world.makes("ann").await;
        world.docker.holds_after("network disconnect", call);
        let job = world.hub.queue("remove", "ann");
        world.docker.is_held().await;
        world.is_killed();
        world.docker.has_container("board-ws-ann", json!({}));
        if took.len() == 2 {
            world
                .docker
                .change(|machine| machine["networks"]["board-ws-ann"] = json!({ "id": "d".repeat(64), "name": "board-ws-ann", "labels": {}, "containers": [], "subnet": null }));
        }
        world.docker.lets_go();
        world.starts();
        assert_eq!(world.end(job).await, ("docker_error".into(), format!("interrupted by a restart; before that it had removed {}.", took.join(" and "))));
        assert_eq!(world.state("taken")[0]["names"], json!(took));
        assert_eq!(world.docker.has("containers"), ["board-ws-ann"]);
    }
}

#[tokio::test]
async fn a_volume_that_went_right_before_a_kill_was_deleted_and_not_lost() {
    for is_kept in [false, true] {
        let mut world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
        world.makes("ann").await;
        world.does("remove", "ann").await;
        world.docker.holds("volume rm board-ws-ann-repo");
        world.clock.move_by(25 * 60 * 60 * 1000);
        let it = world.it().clone();
        let round = tokio::spawn(async move { it.round().await });
        world.docker.is_held().await;
        round.abort();
        _ = round.await;
        world.is_killed();
        // Docker went on with it, and somebody has made one of that name since.
        world.docker.change(|machine| machine["volumes"]["board-ws-ann-repo"]["createdAt"] = "2026-11-28T13:00:00Z".into());
        world.docker.lets_go();
        world.starts();
        if is_kept {
            assert!(world.says("keep ann").await.contains(" board-ws-ann-repo had been deleted already. "));
        }
        world.it().round().await;
        until("the record", || world.state("taken").as_array().filter(|taken| taken.len() == 2).map(drop)).await;
        let names = world.state("taken")[1]["names"].take();
        assert_eq!(names[0], "board-ws-ann-repo");
        assert_eq!((names.as_array().unwrap().len(), world.docker.has("volumes").len()), if is_kept { (1, 4) } else { (4, 1) });
    }
}

#[tokio::test]
async fn when_it_stops_what_runs_is_ended_well_and_told() {
    let mut world = World::new(&[("PROVISION_GRACE_DAYS", "1")]).await;
    world.makes("bob").await;
    world.does("remove", "bob").await;
    world.docker.holds("run --detach");
    let job = world.hub.queue("create", "ann");
    world.docker.is_held().await;
    let running = world.is_taken();
    let docker = &world.docker;
    tokio::join!(running.stop(), async {
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        docker.lets_go();
    });
    // Before it had ended.
    assert_eq!(world.hub.end(job).unwrap()["ok"], true);
    assert_eq!((world.state("accepted"), world.lines_of("provisioner.stopped").len()), (json!([]), 1));

    // A deletion that is under way is finished and written down too.
    world.starts();
    world.docker.holds("volume rm board-ws-bob-files");
    world.clock.move_by(25 * 60 * 60 * 1000);
    let it = world.it().clone();
    let round = tokio::spawn(async move { it.round().await });
    world.docker.is_held().await;
    world.docker.lets_go();
    round.await.unwrap();
    world.stops().await;
    assert_eq!((world.state("deletions"), world.docker.has("volumes")), (json!([]), volumes("ann")));
}

// ---------------------------------------------------------------- workspaces that sleep

#[tokio::test]
async fn a_workspace_is_stopped_with_its_own_time_and_started_as_it_is() {
    let world = World::new(&[]).await;
    world.makes("ann").await;
    let made = world.docker.container("ann");
    // It has just started, by the clock of the tests long after now.
    let refused = world.fails("stop", "ann", "busy").await;
    assert_eq!(refused, "Refused: board-ws-ann started less than 2 minutes ago.");
    world.docker.started_long_ago("ann");
    world.docker.has_workspace("ben");
    world.docker.change(|machine| machine["containers"]["board-ws-ben"]["running"] = false.into());
    let bens = world.docker.container("ben")["id"].as_str().unwrap().to_owned();

    world.docker.forgets_the_calls();
    assert_eq!(world.does("stop", "ann").await, ("ok".into(), "Stopped board-ws-ann; its database shut down cleanly.".into()));
    let stopped = world.docker.container("ann");
    assert_eq!((&stopped["running"], &stopped["stoppedWith"], &stopped["id"]), (&json!(false), &json!(30), &made["id"]));
    assert_eq!(world.does("stop", "ann").await.1, "board-ws-ann is stopped already.");
    let job = world.hub.queue("start", "ann");
    assert_eq!(world.end(job).await, ("ok".into(), "Started board-ws-ann.".into()));
    assert_eq!(world.hub.end(job).unwrap()["image"], made["image"]);
    assert_eq!(world.does("start", "ann").await.1, "board-ws-ann runs already.");
    let asked = world.docker.arguments().into_iter().filter(|call| call.contains(&bens) && !call.contains(" 0")).count();
    assert_eq!(asked, 0, "one that sleeps costs nothing");

    world.docker.started_long_ago("ann");
    world.docker.fault("stopExit137", json!(true));
    let killed = "Stopped board-ws-ann, which did not end within 30 seconds and was killed; its database recovers at its next start.";
    assert_eq!(world.does("stop", "ann").await.1, killed);
    world.docker.fault("startFails", json!(true));
    assert_eq!(world.fails("start", "ann", "start_failed").await, "docker start of board-ws-ann failed: docker start failed: Error response from daemon: cannot start container");
    let notes: Vec<_> = world.state("sleep")["record"].as_array().unwrap().iter().map(|slept| slept["note"].clone()).collect();
    assert_eq!(notes, [json!("busy"), json!(null), json!("already"), json!(null), json!("already"), json!("unclean"), json!("start_failed")]);
}

#[tokio::test]
async fn no_workspace_is_stopped_more_than_six_times_in_an_hour() {
    let mut world = World::new(&[]).await;
    world.docker.has_workspace("thea");
    world.says("allow-sleep thea").await;
    for _ in 0..6 {
        world.docker.change(|machine| machine["containers"]["board-ws-thea"]["running"] = true.into());
        assert_eq!(world.does("stop", "thea").await.0, "ok");
    }
    world.restarts().await;
    world.docker.change(|machine| machine["containers"]["board-ws-thea"]["running"] = true.into());
    assert_eq!(world.fails("stop", "thea", "busy").await, "Refused: board-ws-thea was stopped 6 times in the last hour already.");
    world.clock.move_by(60 * 60 * 1000);
    assert_eq!(world.does("stop", "thea").await.0, "ok");
}

#[tokio::test]
async fn only_what_was_made_here_or_was_allowed_to_sleeps() {
    let world = World::new(&[]).await;
    world.docker.has_workspace("thea");
    let by_hand = "board-ws-thea is not started or stopped by this provisioner: it carries no label board.provisioned=main and the administrator has not said it may sleep (board-provisioner allow-sleep).";
    assert_eq!(world.fails("stop", "thea", "not_managed").await, by_hand);
    assert_eq!(world.fails("start", "nobody", "not_managed").await, "There is no workspace container board-ws-nobody.");
    // To adopt one is about its removal.
    world.says("adopt thea").await;
    assert_eq!(world.fails("stop", "thea", "not_managed").await, by_hand);

    let allowed =
        "thea's workspace may sleep: the hub may have this provisioner stop it while nobody needs it and start it again. board-provisioner forbid-sleep thea undoes this.";
    assert_eq!(world.says("allow-sleep thea").await, allowed);
    assert_eq!(world.does("stop", "thea").await.0, "ok");
    let forbidden = "thea's workspace may not sleep: this provisioner neither stops nor starts it. Its container is stopped now; start it by hand (docker start board-ws-thea) or with board-provisioner allow-sleep thea and a wake from the hub.";
    assert_eq!(world.says("forbid-sleep thea").await, forbidden);
    let refused = "board-ws-thea is not started or stopped by this provisioner: the administrator forbade it to sleep (board-provisioner forbid-sleep).";
    assert_eq!(world.fails("start", "thea", "not_managed").await, refused);
}

#[tokio::test]
async fn where_workspaces_sleep_only_those_that_run_count_toward_the_memory() {
    let world = World::new(&[("PROVISION_MEMORY_BUDGET", "3g")]).await;
    world.makes("ann").await;
    world.docker.started_long_ago("ann");
    world.does("stop", "ann").await;
    world.makes("bob").await;
    world.makes("cyd").await;
    let message = "The memory limits of the 2 workspace containers that run (3 GiB) and this one (1.5 GiB) exceed PROVISION_MEMORY_BUDGET (3g).";
    assert_eq!(world.fails("start", "ann", "memory_budget").await, message);
    world.docker.started_long_ago("bob");
    world.does("stop", "bob").await;
    assert_eq!(world.does("start", "ann").await.0, "ok");
}

#[tokio::test]
async fn weaker_limits_on_stops_are_for_a_provisioner_built_for_tests() {
    let weaker = [("PROVISION_TEST_SLEEP_YOUNG_SECONDS", "1"), ("PROVISION_TEST_SLEEP_STOPS_PER_HOUR", "50")];
    let ordinary = World::new(&weaker).await;
    let ignored = r#"names="PROVISION_TEST_SLEEP_YOUNG_SECONDS,PROVISION_TEST_SLEEP_STOPS_PER_HOUR" reason="this provisioner was not built for tests: it keeps no stop within 2 minutes of a start and at most 6 stops an hour""#;
    assert_eq!(ordinary.lines_of("provisioner.test-settings-ignored"), [ignored]);
    assert!(ordinary.says("status").await.contains("at most 6 stops of a workspace an hour, none of a container that started less than 2 minutes ago."));

    let mut for_tests = World::before_it_starts(&weaker).built_for_tests();
    for_tests.starts();
    let first = "THIS PROVISIONER WAS BUILT FOR TESTS (BOARD_TEST_BUILD): never run it on a server. Its bounds on stops here: no stop within 1 seconds of a start, at most 50 stops an hour.\n";
    assert!(for_tests.says("status").await.starts_with(first));
    assert_eq!(for_tests.lines_of("provisioner.test-build").len(), 1);
}

// ---------------------------------------------------------------- the administrator

#[tokio::test]
async fn status_says_what_goes_on_and_what_waits_for_what() {
    let world = World::new(&[("PROVISION_CREATES_PER_DAY", "3")]).await;
    world.docker.has_workspace("thea");
    world.makes("ann").await;
    world.docker.holds("run --detach");
    let jobs = ["bob", "cyd", "dan"].map(|handle| world.hub.queue("create", handle));
    world.docker.is_held().await;
    until("the limit", || (!world.hub.told(jobs[2]).is_empty()).then_some(())).await;
    let [bob, cyd, dan] = jobs.map(id);
    let ann = id(0);
    let expected = format!(
        "Machine main: connected to the hub since 2026-11-27T12:00:00.000Z.
Sleeping is on (PROVISION_SLEEP): start and stop jobs for the workspaces it made and those allowed to sleep; at most 6 stops of a workspace an hour, none of a container that started less than 2 minutes ago.
Jobs:
  running  {bob} create bob, step start, since 2026-11-27T12:00:00.000Z
  waiting  {cyd} create cyd, for a free place, after the create {bob} (one create at a time)
  held     {dan} create dan, until {DAY_ON} (the day's limit)
In the last 24 hours: 3 of 3 creates, 0 of 2 removals counted toward the day's limits (a job counts from when it got its place, or from its arrival while it waits).
Workspaces: 2 of 8; memory limits 3 GiB of 12g.
  thea                 running  made by hand
  ann                  running  managed, may sleep
Last jobs:
  2026-11-27T12:00:00.000Z {ann} create ann: ok"
    );
    assert_eq!(world.says("status").await, expected);

    let refused = world.runs(&format!("cancel {bob}")).await;
    assert_eq!((refused.code, refused.err), (1, format!("{bob} runs now and cannot be cancelled; it ends by itself.")));
    assert_eq!(world.says(&format!("cancel {cyd}")).await, format!("Cancelled create cyd ({cyd}); the hub is told it failed."));
    assert_eq!(world.end(jobs[1]).await, ("busy".into(), "Cancelled on the server by the administrator (board-provisioner cancel).".into()));
    let refused = world.runs(&format!("release {bob}")).await;
    assert_eq!((refused.code, refused.err), (1, format!("{bob} is not held (it runs).")));
    assert_eq!(world.says(&format!("release {dan}")).await, format!("Released create dan ({dan}); it runs once the hub has accepted it and a slot is free."));
    world.docker.lets_go();
    assert_eq!(world.end(jobs[2]).await.0, "ok");

    let paused = "Paused: no job is given a place from now on, and every job that waits is held, also one that waits for the hub to write it again. A job whose acceptance is on its way to the hub has its place already and runs if the hub takes it, as do the jobs that run. board-provisioner resume goes on.";
    assert_eq!((&*world.says("pause").await, &*world.says("pause").await), (paused, "Paused already."));
    let stop = world.hub.queue("remove", "ann");
    until("it is held", || (!world.hub.told(stop).is_empty()).then_some(())).await;
    let status = world.says("status").await;
    assert!(status.contains("; PAUSED (board-provisioner resume).") && status.contains(&format!("  held     {} remove ann, by the pause\n", id(stop))), "{status}");
    assert_eq!((&*world.says("resume").await, &*world.says("resume").await), ("Resumed; 1 job(s) held by the pause go on, within the day's limits.", "Not paused."));
    assert_eq!(world.end(stop).await.0, "ok");
}

#[tokio::test]
async fn a_command_is_only_what_the_words_say() {
    let mut world = World::before_it_starts(&[]);
    let help = world.says("help").await;
    assert!(help.starts_with("Usage: docker exec board-provisioner board-provisioner <command>\n"));
    for (words, why) in [
        ("rm x", &*help),
        ("adopt", "adopt needs a handle"),
        ("keep ../x", r#""../x" is not a handle"#),
        ("keep -x", r#""-x" is not a handle"#),
        ("release", "release needs a job id (pj_...)"),
        ("cancel --all", r#""--all" is not a job id (pj_ and 22 url-safe characters)"#),
    ] {
        let ended = world.runs(words).await;
        assert_eq!((ended.code, &*ended.err, &*ended.out), (2, why, ""), "{words}");
    }
    assert_eq!(world.runs("status x").await.err, format!("status: too many arguments\n\n{help}"));

    // Something else in the folder is no command, and is not left there.
    world.starts();
    let folder = world.state_file().with_file_name("commands");
    std::fs::write(folder.join("a.json"), r#"{"command":"adopt","arg":"../x"}"#).unwrap();
    std::fs::write(folder.join("b.json"), "x".repeat(5000)).unwrap();
    std::os::unix::fs::symlink(world.token_file(), folder.join("c.json")).unwrap();
    for name in ["a", "b", "c"] {
        let answer = until("an answer", || std::fs::read_to_string(folder.join(format!("{name}.answer"))).ok()).await;
        assert_eq!(answer, r#"{"Err":"not a request of board-provisioner"}"#);
        assert!(!folder.join(format!("{name}.json")).exists());
    }
}

#[tokio::test]
async fn the_token_is_kept_by_a_command_and_the_hubs_own_commands_go_through_here() {
    let mut world = World::before_it_starts(&[]);
    assert_eq!(world.runs("token-check").await.code, 0);
    let new = format!("bp_{}", "n".repeat(43));
    let settings = world.settings();
    let refused = run_command(&["store-token"], &settings, &mut "bp_short\n".as_bytes()).await;
    assert_eq!((refused.code, &*refused.err), (1, "board-provisioner store-token: standard input holds no provisioner token (bp_ and 43 url-safe characters)"));
    let stored = run_command(&["store-token"], &settings, &mut format!("{new}\n").as_bytes()).await;
    assert_eq!((stored.code, stored.err), (0, format!("board-provisioner store-token: stored in {}", world.token_file().display())));
    assert_eq!(std::fs::read_to_string(world.token_file()).unwrap(), format!("{new}\n"));

    // The hub does not know it yet.
    world.starts();
    until("the refusal", || world.lines_of("hub.token-refused").pop()).await;
    assert_eq!(world.lines_of("hub.connect-failed"), [r#"reason="the hub answered 401 invalid_token" retryInMs=1000"#]);
    world.hub.knows().token = new;
    world.is_connected().await;

    let ended = world.runs("hub-admin busy ann").await;
    assert_eq!((ended.code, &*ended.out, &*ended.err), (3, "busy\nann", "busy"));
    world.hub.knows().refuses.insert("/api/provisioner/admin", 404);
    let ended = world.runs("hub-admin busy ann").await;
    assert_eq!((ended.code, &*ended.err), (1, "board-provisioner hub-admin: the hub gave no answer to this; is it the same version?"));
    tilee_disk::replace(&world.token_file(), b"nonsense").unwrap();
    let ended = world.runs("token-check").await;
    let expected = format!("board-provisioner token-check: the token file {} does not hold a provisioner token (bp_ and 43 url-safe characters)", world.token_file().display());
    assert_eq!((ended.code, ended.err), (1, expected));
}

// ---------------------------------------------------------------- the hub comes and goes

#[tokio::test]
async fn what_the_hub_does_not_take_now_it_is_told_later_and_nothing_begins_before_its_yes() {
    let world = World::new(&[]).await;
    world.hub.knows().refuses.insert("/api/provisioner/jobs/", 503);
    let job = world.hub.queue("create", "ann");
    until("the refusal", || world.lines_of("report.failed").pop()).await;
    assert!(world.docker.arguments().iter().all(|call| !call.starts_with("volume create")));
    world.hub.knows().refuses.clear();
    assert_eq!(world.end(job).await.0, "ok");
    assert_eq!(steps(&world, job)[0], "accepted");
}

#[tokio::test]
async fn garbage_on_the_connection_harms_nothing() {
    let world = World::new(&[]).await;
    let none = format!("event: job\ndata: {{\"id\":\"{}\",\"type\":\"exec\",\"handle\":\"ann\"}}\n\n", id(77));
    for text in ["data: \n\n", "event: job\ndata: {\n\n", "event: other\ndata: {}\n\n", &"x".repeat(100_000), "\n\n", &format!("data: {}\n\n", "y".repeat(5000)), &none] {
        world.hub.write(text);
    }
    world.makes("ann").await;
    assert_eq!((world.lines_of("hub.event-dropped").len(), world.lines_of("hub.event-ignored").len(), world.lines_of("job.invalid").len()), (2, 2, 2));
}

#[tokio::test]
async fn a_lost_connection_is_made_again_and_the_jobs_come_with_it() {
    let world = World::new(&[]).await;
    world.hub.drop_connections();
    until("the end of the connection", || world.lines_of("hub.disconnected").pop()).await;
    let job = world.hub.queue("create", "ann");
    assert_eq!(world.end(job).await.0, "ok");
    assert_eq!(world.hub.knows().connections, 2);
    assert_eq!(world.lines_of("hub.disconnected"), [r#"reason="the hub closed the stream" retryInMs=1000"#]);
}

#[tokio::test]
async fn a_hub_cannot_fill_the_log() {
    let world = World::new(&[]).await;
    for _ in 0..200 {
        world.hub.write("event: job\ndata: {}\n\n");
    }
    world.makes("ann").await;
    assert!(world.lines_of("job.invalid").len() < 60);
    // What a job does here is all there.
    assert_eq!((world.lines_of("job.step").len(), world.lines_of("job.done").len()), (4, 1));
}
