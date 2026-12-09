# ROS 2 Lyrical in login shells. Interactive bash gets setup.bash (completions);
# non-interactive login shells (`bash -lc`) source setup.sh to avoid spawning
# register-python-argcomplete on every command.
if [ -n "${BASH_VERSION:-}" ]; then
	case "$-" in
	*i*) [ -r /opt/ros/lyrical/setup.bash ] && . /opt/ros/lyrical/setup.bash ;;
	*)   [ -r /opt/ros/lyrical/setup.sh ] && . /opt/ros/lyrical/setup.sh ;;
	esac
fi
