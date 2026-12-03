function gw --description "cd between git worktrees (fzf), or create one with -n [name [base]]"
    argparse n/new -- $argv
    or return

    set -l tab (printf '\t')
    set -l base ~/code/.worktrees

    # From a worktree, --git-common-dir still points at the main checkout's
    # .git, so its dirname is the main checkout root regardless of cwd.
    # --path-format=absolute because the main checkout itself yields ".git".
    set -l git_common (git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)
    set -l main_root
    if test -n "$git_common"
        set main_root (dirname $git_common)
    end

    if set -q _flag_new
        if test -z "$main_root"
            echo "gw: not inside a git repository" >&2
            return 1
        end
        if test (count $argv) -gt 2
            echo "usage: gw -n [branch [base-ref]]" >&2
            return 1
        end

        set -l branch $argv[1]
        set -l base_ref $argv[2]
        if test -z "$branch"
            read -P "worktree name> " branch
            or return
        end
        set branch (string trim -- "$branch")
        if test -z "$branch"
            return 1
        end

        set -l trimmed (string trim -c '/' -- "$branch")
        set -l dir_name (string replace -a '/' '-' -- "$trimmed")
        if test -z "$dir_name"; or test "$dir_name" = "."; or test "$dir_name" = ".."
            echo "gw: invalid worktree name '$branch'" >&2
            return 1
        end

        set -l repo_name (basename "$main_root")
        set -l wt_dir "$base/$repo_name/$dir_name"
        if test -e "$wt_dir"
            echo "gw: worktree path already exists: $wt_dir" >&2
            return 1
        end

        mkdir -p "$base/$repo_name"
        or return 1

        if test -n "$base_ref"
            git worktree add -b "$branch" "$wt_dir" "$base_ref"
            or return 1
        else if git show-ref --verify --quiet "refs/heads/$branch"
            git worktree add "$wt_dir" "$branch"
            or return 1
        else if git show-ref --verify --quiet "refs/remotes/origin/$branch"
            git worktree add --track -b "$branch" "$wt_dir" "origin/$branch"
            or return 1
        else
            git worktree add -b "$branch" "$wt_dir"
            or return 1
        end

        set -l hook ~/.pi/agent/scripts/subagent-worktree-setup.mjs
        if test -f "$hook"; and type -q node
            REPO_ROOT="$main_root" WT_DIR="$wt_dir" AGENT_CWD="$PWD" BRANCH="$branch" \
                node -e 'process.stdout.write(JSON.stringify({repoRoot:process.env.REPO_ROOT,worktreePath:process.env.WT_DIR,agentCwd:process.env.AGENT_CWD,branch:process.env.BRANCH,index:0,runId:"gw",baseCommit:""}))' \
                | node "$hook" >/dev/null
        end

        cd "$wt_dir"
        return
    end

    set -l entries

    if test -n "$main_root"
        set -l repo_name (basename $main_root)
        for wt in (git worktree list --porcelain | string match -rg '^worktree (.+)')
            if test "$wt" = "$main_root"
                set -a entries "$repo_name/(main checkout)$tab$wt"
            else if string match -q "$base/$repo_name/*" -- $wt
                set -a entries (string replace "$base/" "" -- $wt)$tab$wt
            else
                set -a entries "$wt$tab$wt"
            end
        end
    else
        for d in (find $base -mindepth 2 -maxdepth 2 -type d | sort)
            set -a entries (string replace "$base/" "" -- $d)$tab$d
        end
    end

    set -l sel (
        printf '%s\n' $entries | fzf --prompt="worktree> " \
            --delimiter="$tab" --with-nth=1 \
            --preview 'git -C {2} log --oneline -5'
    )
    set -l path (string split -m1 $tab -- $sel)[2]
    if test -n "$path"
        cd $path
    end
end
