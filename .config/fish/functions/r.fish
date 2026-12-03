# Usage: r myapp    (resolved via zoxide)
#        r .        (current directory)
#        r          (zoxide fuzzy search, replaces current session)
#        r -n       (zoxide fuzzy search, new session)
#        r -n myapp (new session, resolved via zoxide)
#        r -l       (list sessions)
#        r -k       (kill current session)

function r
    argparse l/list k/kill n/new -- $argv
    or return

    if set -q _flag_list
        rex ls
        return
    end

    set -l current (rex whoami --json | jq -r '.session_id // empty')

    if set -q _flag_kill
        test -n "$current"; or begin
            echo "not in a rex session"
            return 1
        end
        rex kill $current
        return
    end

    set -l dir
    switch "$argv[1]"
        case ''
            set dir (zoxide query -i); or return
        case .
            set dir $PWD
        case '*'
            set dir (zoxide query -- $argv[1]); or return
    end

    set -l name (path basename $dir)
    set -l target (rex ls --json | jq -r --arg n $name 'first(.sessions[] | select(.label == $n) | .session_id) // empty')

    if test -z "$target"
        set target (rex new $name -c $dir --json | jq -er '.session_id'); or return
        rex window new -s $target -c $dir -- fish -C pi >/dev/null
    end

    rex do session.select session_id=$target; or return

    if not set -q _flag_new; and test -n "$current" -a "$current" != "$target"
        rex kill $current
    end
end
