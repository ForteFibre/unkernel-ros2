# ROS 2 Lyrical in login shells (bash only: setup.bash is bash's).
if [ -n "${BASH_VERSION:-}" ] && [ -r /opt/ros/lyrical/setup.bash ]; then
	. /opt/ros/lyrical/setup.bash
fi
