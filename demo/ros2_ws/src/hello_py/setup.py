from setuptools import find_packages, setup

package_name = "hello_py"

setup(
    name=package_name,
    version="0.1.0",
    packages=find_packages(),
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
    ],
    install_requires=["setuptools"],
    zip_safe=True,
    maintainer="user",
    maintainer_email="user@unkernel.local",
    description="Minimal ROS 2 Python demo for unkernel-ros2",
    license="Apache-2.0",
    entry_points={
        "console_scripts": [
            "hello = hello_py.hello:main",
        ],
    },
)
