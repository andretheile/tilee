# The commands of the workspace's projects on an assistant's search
# path, also in a login shell, whose /etc/profile sets PATH anew. The runner names their folders in
# BOARD_PROJECT_PATH (crates/runner/src/agents/run.rs); only the runner's folders of the projects' own commands
# are taken (one small script per command a project declares), never a project's environment.
if [ -n "${BOARD_PROJECT_PATH:-}" ]; then
  _board_ifs=$IFS
  IFS=:
  for _board_dir in $BOARD_PROJECT_PATH; do
    case "$_board_dir" in
      /var/lib/board/project-commands/project[1-4])
        case ":$PATH:" in
          *":$_board_dir:"*) ;;
          *) PATH="$PATH:$_board_dir" ;;
        esac
        ;;
    esac
  done
  IFS=$_board_ifs
  unset _board_ifs _board_dir
  export PATH
fi
