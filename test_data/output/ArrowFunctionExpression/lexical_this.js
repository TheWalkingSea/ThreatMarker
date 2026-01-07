var obj = {
  value: 100,
  regularFunc: function () {
    var arrowFunc = () => {
      return this.value;
    };
    return arrowFunc();
  }
};

var result = (obj.regularFunc(), 100);
100;
