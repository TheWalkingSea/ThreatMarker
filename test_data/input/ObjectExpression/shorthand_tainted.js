var name = "John";
var age = 25;
var tainted = document.value;

var obj1 = {
    name,
    age
};

var obj2 = {
    tainted,
    clean: 42
};

obj1.name;
obj1.age;
obj2.tainted;
obj2.clean;
